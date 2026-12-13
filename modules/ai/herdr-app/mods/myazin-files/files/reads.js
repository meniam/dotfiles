// Tree behavior follows Herdr 0.1.16's Files mod, with Myazin Files'
// centre-tab location, filter, per-folder settings and paged listings.
import { panelStatus } from "../changes/git/reads.js";
import { readdir } from "fs/promises";
import { arm } from "../views/motion.js";
import { spaces, panes, focused, exec, watchFolder, window, layout } from "herdr";
import { PER_FOLDER, TOTAL_ROWS, parseStatus, sortEntries } from "./model.js";
import { pickIndex, pickListing } from "./shell.js";
import { indexOf } from "./filter.js";

const INDEX_BYTES = 4000000;
const INDEX_DEPTH = 12;
// A home folder or /, which hold far more than a project, are searched less deep.
const SHALLOW_DEPTH = 5;
const SHALLOW_ROOT = /^\/(?:(?:home|Users)\/[^/]+|root)?$/;
const REINDEX_MS = 30000;
// A folder that keeps changing, such as one an agent is writing in, is read again at most this often.
const RESTALE_MS = 5000;
// A watched folder reports its own changes, so the timer only double-checks it this often.
const WATCHED_CHECK_MS = 60000;
const WATCH_BATCH_MS = 120;
const MAX_MARK_TEXT = 512 * 1024;

// A directory event may describe either its contents or its own rename.
// A root event signals overflow. Unknown spellings also need a full refresh.
export function changedFolders(root, folders, paths, dirty = new Set()) {
  const prefix = root.endsWith("/") ? root : root + "/";
  for (const path of paths) {
    if (!path.startsWith(prefix) || path === prefix) return null;
    const relative = path.slice(prefix.length).replace(/\/+$/, "");
    const slash = relative.lastIndexOf("/");
    const parent = slash < 0 ? "" : relative.slice(0, slash);
    if (!parent || folders.has(parent)) dirty.add(parent);
    if (folders.has(relative)) dirty.add(relative);
  }
  return dirty;
}

// Whether the layout shows this panel: no hidden block on the way, and the active child of every stack.
// A layout without the panel counts as shown, so the tree still reads there.
function panelShown(node, mod) {
  let found = false;
  const walk = (n, visible) => {
    if (!n || typeof n !== "object") return false;
    const here = visible && !n.hidden;
    if (n.content?.mod === mod) { found = true; if (here) return true; }
    return (n.children ?? []).some((c) => walk(c, here && (n.type !== "stack" || n.active == null || n.active === c.id)));
  };
  return walk(node, true) || !found;
}
const SKIPPED = [".git", "node_modules", ".venv", "__pycache__", "target", "dist", ".next"];

// Every file under the folder, for the filter: Git's own list where there is one, so ignored
// files stay out, else find without the folders that are usually huge, cut at a size. A folder
// Git ignores, such as node_modules, gets an empty list from Git, so find reads it instead.
async function gitListing(root, on, paths = null) {
  const only = paths ? ["--", ...paths] : [];
  const lsFiles = (...flags) =>
    exec("git", ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=off",
      "ls-files", "-z", ...flags, ...only], { cwd: root, on }).catch(() => null);
  const [git, gone] = await Promise.all([lsFiles("--cached", "--others", "--exclude-standard"), lsFiles("--deleted")]);
  if (git?.code !== 0 || gone?.code !== 0) return null;
  if (!gone.stdout) return git.stdout;
  const deleted = new Set(gone.stdout.split("\0").filter(Boolean));
  return git.stdout.split("\0").filter((path) => !deleted.has(path)).join("\0");
}

// Use literal pathspecs for a short batch of file changes. An overflow,
// ignore-rule change or truncated index needs a full scan.
async function updateIndex(root, on, index, events) {
  if (!index?.git || index.capped || !events?.size || on) return null;
  const prefix = root.replace(/\/+$/, "") + "/";
  const paths = [];
  let length = 0;
  for (const event of events) {
    if (!event.startsWith(prefix)) return null;
    const path = event.slice(prefix.length).replace(/\/+$/, "");
    length += path.length;
    if (!path || length > 24000 || path.split("/").some(part => [".git", ".gitignore", ".gitmodules", ".", ".."].includes(part))) return null;
    paths.push(path);
  }
  const listing = await gitListing(root, on, paths);
  if (listing === null || (listing && !listing.endsWith("\0"))) return null;
  const touched = new Set(paths);
  const fresh = new Set(listing.split("\0").filter(Boolean));
  const kept = [];
  let changed = false;
  for (const file of index.files) {
    let hit = touched.has(file);
    for (let i = file.indexOf("/"); !hit && i >= 0; i = file.indexOf("/", i + 1))
      hit = touched.has(file.slice(0, i));
    if (hit && !fresh.delete(file)) changed = true;
    else kept.push(file);
  }
  if (!changed && !fresh.size) return index;
  const next = indexOf([...kept, ...fresh, ""].join("\0"));
  return next.capped ? null : { ...next, git: true };
}

async function everyFile(root, on) {
  const listing = await gitListing(root, on);
  if (listing) return { ...indexOf(listing), git: true };
  const depth = SHALLOW_ROOT.test(root.replace(/\/+$/, "") || "/") ? SHALLOW_DEPTH : INDEX_DEPTH;
  const prune = SKIPPED.map((name) => `-name '${name}'`).join(" -o ");
  const script = `find . -mindepth 1 -maxdepth "$1" \\( ${prune} \\) -prune -o ! -type d -print0 | head -c "$2"`;
  const windowsIndex = async () => {
    const { program, args } = pickIndex(root, depth, INDEX_BYTES);
    return exec(program, args, { cwd: root, on });
  };
  let found;
  if (!on && window()?.platform === "windows") found = await windowsIndex();
  else {
    try {
      found = await exec("sh", ["-c", script, "index", String(depth), String(INDEX_BYTES)], { cwd: root, on });
    } catch (e) {
      if (!on || !String(e).includes("cannot start sh: program not found")) throw e;
      found = await windowsIndex();
    }
  }
  if (found.code !== 0) throw new Error(found.stderr || "Cannot list this folder.");
  return indexOf(found.stdout);
}

const SHELL_LISTS = new WeakSet();
// Avoid paying twice on every refresh of oversized directories. Retry after
// a minute in case the directory shrank.
const oversized = new Map();

// Local listings use Herdr's filesystem directly. Keep the NUL-delimited
// command for remote machines and runtimes without typed directory entries.
export async function directory(path, on, limit = PER_FOLDER) {
  if (!on && window()?.platform !== "windows" && !(oversized.get(path) > Date.now())) {
    try {
      const entries = await readdir(path, { withFileTypes: true });
      const visible = [], hidden = [];
      for (const entry of entries) {
        const name = entry.name;
        if (name === ".git") continue;
        const list = name.startsWith(".") ? hidden : visible;
        if (list.length <= limit) list.push({ name, dir: entry.isDirectory() });
        if (visible.length > limit) break;
      }
      return visible.concat(hidden).slice(0, limit + 1);
    } catch (error) {
      // Herdr caps readdir at 10,000 names or 1 MiB. The shell can still
      // return the first page. Do not retry ordinary missing or unreadable paths.
      if (String(error).includes("fs.readdir limit")) {
        oversized.delete(path);
        oversized.set(path, Date.now() + 60000);
        if (oversized.size > 64) oversized.delete(oversized.keys().next().value);
      } else if (!(error instanceof TypeError)) throw error;
    }
  }
  const platform = on ? null : window()?.platform;
  const listing = pickListing(path, limit, platform);
  let r;
  try {
    r = await exec(listing.program, listing.args, { on });
  } catch (e) {
    if (!on || !String(e).includes("cannot start sh: program not found")) throw e;
    const windows = pickListing(path, limit, "windows");
    r = await exec(windows.program, windows.args, { on });
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder.");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2)
    out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  SHELL_LISTS.add(out);
  return out;
}

// ls -d never lists contents, -L follows links, -p marks directories.
// A newline in a path would break the one-name-per-line protocol.
async function directoryLinks(names) {
  const dirs = new Set();
  const plain = [];
  for (const name of names) {
    if (!name.includes("\n")) plain.push(name);
    else if ((await exec("test", ["-d", name]).catch(() => null))?.code === 0) dirs.add(name);
  }
  if (plain.length) {
    const result = await exec("ls", ["-1Ldp", ...plain]).catch(() => null);
    for (const line of (result?.stdout ?? "").split("\n")) {
      if (line.endsWith("/")) dirs.add(line.slice(0, -1));
    }
  }
  return dirs;
}

// Where a space is now: a terminal's folder in its shown tab, else in its other tabs. The
// space's own folder is where it was made, which its terminals may have long left.
function liveFolder(space) {
  const tabs = space?.tabs ?? [];
  const order = [...tabs.filter((t) => t.active), ...tabs.filter((t) => !t.active)].map((t) => t.id);
  const all = panes();
  for (const tab of order) {
    const pane = all.find((p) => p.tab === tab && p.cwd);
    if (pane) return pane.cwd;
  }
  return null;
}

export const readMethods = {
  // The focused pane's folder. A file or diff tab has no folder of its own, so looking at
  // one keeps the tree where it was instead of jumping back to the space's.
  location() {
    const space = spaces().find((s) => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on =
      f?.pane === null
        ? f.terminal?.includes("/")
          ? f.terminal.split("/")[0]
          : null
        : (space?.machine ?? null);
    // A file or diff tab carries no cwd of its own: only a terminal pane (a pane entry
    // with no mod) contributes one, or the focused entry's cwd when it names a terminal.
    // `f?.terminal` is null for mod panes even while their `mod` is still attaching,
    // so it keeps a just-opened viewer from leaking the pane's default cwd.
    const cwd =
      pane && !pane.mod && f?.terminal
        ? (pane.cwd || f?.cwd || null)
        : !pane && f?.terminal
          ? (f?.cwd ?? null)
          : null;
    if (!cwd && this.place?.space === space?.id && this.place?.cwd) return this.place;
    return (this.place = { cwd: cwd || liveFolder(space) || space?.folder, on, space: space?.id });
  },

  placeKey() {
    return JSON.stringify(this.location());
  },

  current(context) {
    return !this.closed && this.context === context && this.placeKey() === context.key;
  },

  // A folder's own state is kept, so coming back to it is where you left it.
  shown() {
    return this.part !== "git" && window()?.active !== false && window()?.visible !== false && panelShown(layout(), "myazin-files");
  },

  // The timer's refresh: none while the panel is hidden (it catches up when shown), and only a
  // check a minute while the folder is watched.
  tick(cx) {
    if (!this.shown()) { this.stale = true; return; }
    if (this.watched && !this.on && Date.now() - (this.tickedAt ?? 0) < WATCHED_CHECK_MS) return;
    this.tickedAt = Date.now();
    this.refresh(cx);
  },

  // Herdr cancels a spawned task without settling its promise. Only own
  // disposable reads here: Git scans shared with Changes must finish.
  spawnRead(cx, work) {
    const tasks = this.context.tasks ??= new Set();
    for (const task of tasks) if (task.is_done()) tasks.delete(task);
    const task = cx.spawn(work);
    if (task) tasks.add(task);
    return task;
  },

  cancelReads() {
    this.watchRequest?.cancel?.();
    this.watchRequest = null;
    this.hoverTask?.cancel();
    this.hoverTask = null;
    this.hoverPath = null;
    this.reindexLater?.cancel();
    this.reindexLater = null;
    for (const task of this.context?.tasks ?? []) task.cancel();
    this.context?.tasks?.clear();
    this.indexing = null;
    this.loading = null;
  },

  // Read independent paths together and publish one tree per batch.
  // Limit remote concurrency to two reads.
  async readFolders(paths, token, cx) {
    const { root, on } = this;
    const batchSize = on ? 2 : 4;
    let problem = null;
    for (let i = 0; i < paths.length; i += batchSize) {
      if (this.closed || token !== this.context) return;
      const batch = paths.slice(i, i + batchSize);
      const results = await Promise.all(batch.map(async (path) => {
        if (path && !this.folders.has(path)) return;
        try {
          return await this.loadFolder(path, root, on, token, cx, true);
        } catch (error) {
          return { path, error };
        }
      }));
      if (this.closed || token !== this.context) return;
      for (const result of results) {
        if (!result?.error) continue;
        const { path, error } = result;
        if (!path) { this.allocateEntries(); throw error; }
        if (!this.folders.has(path)) continue;
        const cut = path.lastIndexOf("/");
        const parent = cut < 0 ? "" : path.slice(0, cut);
        const name = path.slice(cut + 1);
        const listing = this.folderLists.get(parent);
        if (!listing || listing.length > (this.pageSizes?.get(parent) ?? PER_FOLDER) || listing.some(entry => entry.name === name)) {
          problem ??= error.message ?? String(error);
          continue;
        }
        for (const folder of this.folders) if (folder === path || folder.startsWith(path + "/")) {
          this.folders.delete(folder);
          this.folderLists.delete(folder);
          this.folderReads.delete(folder);
        }
      }
      if (results.some(Boolean)) {
        this.allocateEntries();
        cx.notify();
      }
    }
    return problem;
  },

  // Keep the most recent closed folders in this tree. Open folders stay
  // authoritative until refresh. No file contents or search indexes are saved.
  cacheClosed() {
    let count = 0;
    for (const path of [...this.folderLists.keys()].reverse()) {
      if (path && !this.folders.has(path) && ++count > 16) this.folderLists.delete(path);
    }
  },

  saveTree() {
    // Limit background snapshots to eight projects and 32 listings apiece.
    const lists = new Map();
    let remaining = TOTAL_ROWS + 1;
    for (const path of ["", ...this.folders]) {
      const list = this.folderLists.get(path);
      if (!list || list.length > remaining) continue;
      lists.set(path, list);
      remaining -= list.length;
      if (lists.size === 32) break;
    }
    this.saved.set(this.key, { folders: this.folders, lists, row: this.treeRow, rootClosed: this.rootClosed, pageSizes: this.pageSizes });
    if (this.saved.size > 8) this.saved.delete(this.saved.keys().next().value);
  },

  refresh(cx, dirty = null) {
    const place = this.location();
    const { cwd, on } = place;
    const key = JSON.stringify(place);
    if (key !== this.key) {
      this.cancelReads();
      if (this.key) this.saveTree();
      const kept = this.saved.get(key);
      this.saved.delete(key);
      this.key = key;
      this.context = { key };
      dirty = null;
      this.root = cwd;
      this.on = on;
      this.entries = new Map();
      this.folderLists = kept?.lists ?? new Map();
      this.rootClosed = kept?.rootClosed ?? false;
      this.treeRow = kept?.row ?? 0;
      this.restoreRow = this.treeRow;
      this.folderReads = new Map();
      this.pageSizes = kept?.pageSizes ?? new Map();
      this.folders = kept?.folders ?? new Set();
      this.markSource = null;
      this.marks = {};
      this.top = null;
      this.treeError = null;
      this.indexError = null;
      this.index = null;
      if (kept) this.allocateEntries();
      this.scrollTo = null;
      this.cursor = null;
      this.watch(cx);
    }
    this.ensureIndex(cx);
    if (!cwd || this.loading === this.context) return;
    if (window()?.active === false) { this.stale = true; return; }
    const token = this.context;
    const began = Date.now();
    token.changed = dirty ? token.events : null;
    token.events = undefined;
    this.loading = token;
    if (!dirty) cx.notify();
    // Keep the shared scan independent of the cancellable tree task.
    const marks = new Promise((resolve) => {
      cx.spawn(async () => {
        try {
          await this.loadMarks(cwd, on, token);
          resolve(null);
        } catch (error) {
          resolve(error);
        }
      });
    });
    this.spawnRead(cx, async (cx) => {
      try {
        const paths = ["", ...this.folders].filter((path) => !dirty || dirty.has(path));
        const folderError = await this.readFolders(paths, token, cx);
        const error = await marks;
        if (error) throw error;
        if (this.current(token)) this.treeError = folderError;
      } catch (e) {
        if (this.current(token)) this.treeError = e.message ?? String(e);
      } finally {
        if (this.loading === token) {
          this.loading = null;
          token.nextRead = began + Math.min(30000, 4 * (Date.now() - began));
          if (token.dirty !== undefined) this.scheduleWatch(cx, token);
        }
        cx.notify();
      }
    });
  },

  // Dirent does not distinguish files from symlinks. Probe only candidate
  // names, across folders, after the first frame. Never descend into a link.
  checkLinks(path, list, token, cx, changed) {
    if (!cx || this.on || SHELL_LISTS.has(list) || window()?.platform === "windows") return;
    const prefix = this.root.replace(/\/+$/, "") + "/" + (path ? path + "/" : "");
    const items = [];
    list.forEach((item, index) => {
      if (item.dir && !item.link) return;
      const name = prefix + item.name;
      if (!changed || changed.has(name)) items.push({ path, list, index, name });
    });
    if (!items.length) return;
    if (token.links) {
      token.links.push(...items);
      return;
    }
    token.links = items;
    cx.timer.after(30, (cx) => {
      token.links = null;
      if (this.closed || token !== this.context) return;
      this.spawnRead(cx, async (cx) => {
        const corrections = new Map();
        for (let i = 0; i < items.length;) {
          if (this.closed || token !== this.context) return;
          const part = [];
          let length = 0;
          while (i < items.length && length < 24000 && part.length < 512) {
            const item = items[i++];
            if (this.folderLists.get(item.path) !== item.list) continue;
            part.push(item);
            length += item.name.length + 1;
          }
          if (!part.length) continue;
          const dirs = await directoryLinks(part.map((item) => item.name));
          if (this.closed || token !== this.context) return;
          for (const { path, list, index, name } of part) {
            const item = list[index];
            const linked = dirs.has(name);
            if (linked === item.dir || this.folderLists.get(path) !== list) continue;
            if (!corrections.has(path)) corrections.set(path, { list, next: list.slice() });
            corrections.get(path).next[index] = { name: item.name, dir: linked, link: linked };
          }
        }
        let changed = false;
        for (const [path, { list, next }] of corrections) {
          if (this.folderLists.get(path) !== list) continue;
          this.folderLists.set(path, next);
          changed = true;
        }
        if (changed) {
          this.allocateEntries();
          cx.notify();
        }
      });
    });
  },

  async loadFolder(path, root, on, token, cx, defer = false) {
    if (!this.current(token)) return;
    const request = {};
    const reads = this.folderReads;
    reads.set(path, request);
    let list;
    try {
      list = await directory(path ? `${root}/${path}` : root, on, this.pageSizes?.get(path));
      if (!this.current(token) || reads.get(path) !== request || (path && !this.folders.has(path))) return;
    } catch (e) {
      if (!this.current(token) || reads.get(path) !== request) return;
      if (this.folderLists.delete(path) && !defer) this.allocateEntries();
      throw e;
    } finally {
      if (reads.get(path) === request) reads.delete(path);
    }
    // A folder that reads as before changes nothing: a refresh reads every open folder, and
    // sorting them all again after each read took 670 ms for a hundred open folders.
    const before = this.folderLists.get(path);
    if (before && sameList(before, list)) {
      if (!SHELL_LISTS.has(list)) this.checkLinks(path, before, token, cx, defer ? token.changed : null);
      if (this.entries.has(path)) return false;
      if (!defer) this.allocateEntries();
      return true;
    }
    this.folderLists.set(path, list);
    this.checkLinks(path, list, token, cx);
    if (!defer) this.allocateEntries();
    return true;
  },

  moreEntries(path, cx) {
    if (this.folderReads.has(path)) return;
    const { context, root, on } = this;
    const limit = this.pageSizes.get(path) ?? PER_FOLDER;
    this.pageSizes.set(path, limit + PER_FOLDER);
    this.spawnRead(cx, async (cx) => {
      try {
        await this.loadFolder(path, root, on, context, cx);
      } catch (e) {
        if (this.current(context)) this.treeError = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  allocateEntries() {
    const entries = new Map();
    const more = new Set();
    const walk = (path) => {
      const list = this.folderLists.get(path);
      if (!list) return;
      const limit = this.pageSizes?.get(path) ?? PER_FOLDER;
      if (list.length > limit) more.add(path);
      const { selected, children } = sortedPart(list, limit);
      entries.set(path, selected);
      for (const name of children) {
        const child = path ? path + "/" + name : name;
        if (this.folders.has(child)) walk(child);
      }
    };
    walk("");
    this.more = more;
    this.entries = entries;
  },

  // Writes nothing under .git, or the folder watch would see its own read and refresh again.
  async loadMarks(root, on, token) {
    const scan = await panelStatus(this.git, "files", root, on).catch(() => null);
    const top = scan?.top;
    if (!this.current(token)) return;
    if (top?.code !== 0) {
      this.top = null;
      this.markSource = null;
      this.marks = {};
      return;
    }
    const gitTop = top.stdout.replace(/\r?\n$/, "");
    // Changes needs separate add/delete rows. Preserve the tree's rename
    // marks by asking Git again only when a staged pair could be a rename.
    const raw = scan.status.stdout ?? "";
    const possibleRename = /(?:^|\0)A/.test(raw) && /(?:^|\0)D/.test(raw);
    const [status, modules] = await Promise.all([
      possibleRename
        ? this.git.git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"], gitTop, on).catch(() => scan.status)
        : scan.status,
      exec("git", ["config", "--file", `${gitTop}/.gitmodules`, "--get-regexp", "^submodule\\..*\\.path$"], { cwd: root, on }).catch(() => null),
    ]);
    if (!this.current(token)) return;
    // Git's spelling of the top (forward slashes, its own drive-letter case on Windows) is
    // kept; marks are compared through markKey, so it needn't match the root's.
    this.top = gitTop;
    if (status?.code !== 0) return;
    const paths = modules?.code === 0 ? modules.stdout : "";
    const previous = this.markSource;
    if (previous?.top === gitTop && previous.status === status.stdout && previous.paths === paths) return;
    const submodules = paths.split("\n").filter(Boolean).map((line) => line.slice(line.indexOf(" ") + 1));
    this.marks = parseStatus(status.stdout, gitTop, submodules);
    // Keep folder colours and their index on repeated edits to an already modified file.
    this.markSource = status.stdout.length + paths.length <= MAX_MARK_TEXT
      ? { top: gitTop, status: status.stdout, paths } : null;
  },

  // Keep the watcher armed while reads run. A burst needs one trailing read,
  // even when its last event arrived during a slower refresh.
  scheduleWatch(cx, token) {
    if (token.scheduled || this.loading === token || this.closed) return;
    token.scheduled = true;
    cx.timer.after(Math.max(token.watchDelay ?? WATCH_BATCH_MS, (token.nextRead ?? 0) - Date.now()), (cx) => {
      token.scheduled = false;
      if (this.closed || token !== this.context || this.loading === token) return;
      const dirty = token.dirty;
      token.dirty = undefined;
      if (this.shown()) this.refresh(cx, this.treeError ? null : dirty);
      else this.stale = true;
    });
  },

  // A local folder says when it changes; another machine's is read on the timer alone.
  watch(cx) {
    const { root, on, key, context } = this;
    if (on || !root || this.watched === context) return;
    // A home folder or / changes all the time; the timer reads it instead.
    if (SHALLOW_ROOT.test(root.replace(/\/+$/, "") || "/")) return;
    this.watched = context;
    cx.spawn(async (cx) => {
      try {
        while (!this.closed && this.context === context) {
          const request = watchFolder(root);
          this.watchRequest = request;
          const paths = await request;
          if (this.watchRequest === request) this.watchRequest = null;
          if (this.closed || this.context !== context) return;
          if (!paths.length) break;
          this.changes = (this.changes ?? 0) + 1;
          // Back off during sustained builds and revert on the first quiet edit.
          const now = Date.now();
          context.watchDelay = now - context.lastEvent < 500
            ? Math.min(800, context.watchDelay * 2) : WATCH_BATCH_MS;
          context.lastEvent = now;
          if (context.events !== null) {
            context.events ??= new Set();
            if (context.events.size + paths.length > 128) context.events = null;
            else for (const path of paths) context.events.add(path);
          }
          if (this.index?.key === key) {
            this.index.stale = true;
            if (context.indexEvents !== null) {
              context.indexEvents ??= new Set();
              if (context.indexEvents.size + paths.length > 64) context.indexEvents = null;
              else for (const path of paths) context.indexEvents.add(path);
            }
          }
          if (context.dirty !== null) context.dirty = changedFolders(root, this.folders, paths, context.dirty);
          this.scheduleWatch(cx, context);
        }
      } catch {
        // No watcher here: the timer still refreshes.
      }
      if (this.watched === context) this.watched = null;
    });
  },

  // The filter's list of every file, read when it's first needed, again once the folder
  // changes on disk but at most every 5 seconds, and every 30 for a folder that can't be watched.
  ensureIndex(cx) {
    const { root, on, key, context } = this;
    if (!root || !this.filterText() || this.indexing === context) return;
    const index = this.index?.key === key ? this.index : null;
    const age = index ? Date.now() - index.at : Infinity;
    if (index && age < (index.stale ? RESTALE_MS : REINDEX_MS)) {
      // The last change before a quiet spell still gets read, once the wait is over.
      if (index.stale && !this.reindexLater) {
        this.reindexLater = cx.timer.after(RESTALE_MS - age, (cx) => {
          this.reindexLater = null;
          this.ensureIndex(cx);
        });
      }
      return;
    }
    this.indexing = context;
    this.spawnRead(cx, async (cx) => {
      try {
        // A change on disk while the list is read leaves it stale, to be read again.
        const changes = this.changes;
        const events = context.indexEvents;
        context.indexEvents = undefined;
        const partial = index?.stale && age < REINDEX_MS ? await updateIndex(root, on, index, events) : null;
        if (!this.current(context)) return;
        const next = partial ?? await everyFile(root, on);
        if (this.current(context)) {
          this.index = Object.assign(next, { key, at: Date.now(), stale: this.changes !== changes });
          this.indexError = null;
        }
      } catch (e) {
        context.indexEvents = null;
        if (this.current(context)) this.indexError = e.message ?? String(e);
      } finally {
        if (this.indexing === context) {
          this.indexing = null;
          if (this.context === context && this.index?.stale && !this.indexError && !this.closed) this.ensureIndex(cx);
        }
        cx.notify();
      }
    });
  },

  // Preload just one local folder after the pointer rests. A click always
  // revalidates it and a late preload cannot replace an explicit read.
  hoverFolder(path, cx) {
    if (path === this.hoverPath) return;
    this.hoverTask?.cancel();
    this.hoverTask = null;
    this.hoverPath = path;
    if (!path || this.on || this.folders.has(path) || this.folderLists.has(path)) return;
    const token = this.context;
    this.hoverTask = cx.timer.after(180, (cx) => {
      if (!this.current(token) || this.closed || !this.shown() || this.folders.has(path)) return;
      this.spawnRead(cx, async () => {
        try {
          const list = await directory(this.root + "/" + path, null);
          if (!this.current(token) || this.hoverPath !== path || this.folders.has(path) || this.folderLists.has(path)) return;
          this.folderLists.set(path, list);
          this.cacheClosed();
        } catch { /* Report errors only on an explicit open. */ }
      });
    });
  },

  toggleFolder(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(`${path}/`)) {
        this.folders.delete(folder);
        this.folderReads.delete(folder);
      }
      this.cacheClosed();
      this.allocateEntries();
    } else {
      this.folders.add(path);
      const cached = this.folderLists.get(path);
      if (cached) {
        this.folderLists.delete(path);
        this.folderLists.set(path, cached);
        this.allocateEntries();
      }
      const { root, on, context } = this;
      this.spawnRead(cx, async (cx) => {
        try {
          await this.loadFolder(path, root, on, context, cx);
          // Its rows fade in once they're there (views/motion.js).
          if (!cached && this.context === context && this.folders.has(path)) arm(`open:${path}`, cx);
        } catch (e) {
          if (this.current(context)) this.treeError = e.message ?? String(e);
        }
        cx.notify();
      });
    }
    cx.notify();
  },

};

const sameList = (a, b) =>
  a.length === b.length && a.every((entry, i) => (entry.link || entry.dir === b[i].dir) && entry.name === b[i].name);

// A folder's first `count` entries sorted, kept per listing: a listing is replaced, never
// changed, when its folder reads differently.
const SORTED = new WeakMap();
function sortedPart(list, count) {
  // A larger page can still cover exactly the same entries.
  count = Math.min(count, list.length);
  const known = SORTED.get(list);
  if (known?.count === count) return known;
  const selected = sortEntries(list.slice(0, count));
  const part = { count, selected, children: selected.filter((item) => item.dir).map((item) => item.name) };
  SORTED.set(list, part);
  return part;
}
