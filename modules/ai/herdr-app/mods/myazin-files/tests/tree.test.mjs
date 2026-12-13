import { panelStatus, readStatus } from "../changes/git/reads.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./load.mjs";

function tree() {
  const calls = [];
  const box = {
    relative() { return this; }, flex_1() { return this; }, min_h() { return this; },
    min_w() { return this; }, child() { return this; }, absolute() { return this; },
    inset_0() { return this; }, track_scroll() { return this; },
    on_mouse_move() { return this; }, on_hover() { return this; },
    on_mouse_down(_, fn) { this.press = fn; return this; },
    on_item_click(fn) { this.click = fn; return this; },
    on_item_secondary_click(fn) { this.menu = fn; return this; },
  };
  const { treeMethods } = load("views/tree.js", "treeMethods", {
    TOTAL_ROWS: 5000, armed: () => false, v_flex: () => box, Scrollbar: { vertical: () => box },
    v_virtual_list(id, count, height, key, render) {
      return Object.assign(box, { id, count, height, key, render });
    },
  });
  return {
    ...treeMethods, calls, context: {}, folders: new Set(), entries: new Map(), dotfiles: true,
    filterText: () => "", openFiles: () => new Set(), treeFocus: { focus() {} },
    row(key) { calls.push(key); return key; },
    openFile(file) { calls.push(["open", file.path]); },
    keepFile(file) { calls.push(["keep", file.path]); },
    toggleFolder(key) { calls.push(["toggle", key]); },
    revealFolder(key) { calls.push(["reveal", key]); },
    targetOf: (key) => key, showRowMenu(key) { calls.push(["menu", key]); },
    root: "/repo",
  };
}

test("a 5000-row tree builds only the requested range and reuses the flattened rows", () => {
  const t = tree();
  const dirs = Array.from({ length: 10 }, (_, i) => ({ dir: true, name: "d" + i }));
  t.entries.set("", dirs);
  for (const { name } of dirs) {
    t.folders.add(name);
    t.entries.set(name, Array.from({ length: 499 }, (_, i) => ({ name: "." + i, dir: false })));
  }
  const rows = t.visibleRows();
  const list = t.rowList(rows);
  assert.equal(list.count, 5000);
  assert.equal(list.height, 26);
  assert.equal(t.calls.length, 0);
  list.render({ start: 2000, end: 2028 });
  assert.equal(t.calls.length, 28);
  assert.equal(t.calls[0], list.key(2000));
  assert.equal(t.visibleRows(), rows);
  t.dotfiles = false;
  assert.equal(t.visibleRows().length, 10);
  t.entries = new Map();
  assert.equal(t.visibleRows().length, 0);
});

test("list clicks keep file, folder, menu and filter actions and ignore stale roots", () => {
  const t = tree();
  const rows = [{ relative: "src", dir: true }, { relative: "file", dir: false }];
  const list = t.rowList(rows);
  list.press({ click_count: 1 });
  list.click("src");
  list.click("file");
  list.press({ click_count: 2 });
  list.click("file");
  list.click("src");
  list.menu("file", {}, { stop_propagation() {} });
  t.rowList(rows, {}, false, true).click("src");
  t.context = {};
  list.click("file");
  assert.deepEqual(t.calls, [["toggle", "src"], ["open", "/repo/file"], ["keep", "/repo/file"],
    ["menu", "file"], ["reveal", "src"]]);
});

test("keyboard navigation scrolls only past a viewport edge", () => {
  const t = tree();
  t.treeScroll = { offset: () => ({ y: 52 }), viewport_size: () => ({ height: 260 }),
    scroll_to_item: (i) => t.calls.push(i) };
  for (const i of [2, 11, 12, 1]) t.revealRow(i);
  assert.deepEqual(t.calls, [3, 1]);
});

const { readMethods, changedFolders } = load("files/reads.js", "readMethods, changedFolders", { window: () => ({}) });

test("a watcher batch touches only open directories, with full fallback for overflow", () => {
  const folders = new Set(["src", "src/lib", "docs"]);
  const paths = ["/repo/src/a", "/repo/src/b", "/repo/closed/c"];
  const dirty = changedFolders("/repo", folders, paths);
  assert.deepEqual([...dirty], ["src"]);
  changedFolders("/repo", folders, ["/repo/src/lib", "/repo/top"], dirty);
  assert.deepEqual([...dirty], ["src", "src/lib", ""]);
  assert.equal(changedFolders("/repo", folders, ["/repo"]), null);
  assert.equal(changedFolders("/repo", folders, ["/other/name"]), null);
});

test("events during a read trigger one trailing pass, never a read of the previous tree", async () => {
  const timers = [], tasks = [], reads = [];
  const cx = { timer: { after: (_, fn) => timers.push(fn) }, notify() {}, spawn: (fn) => { tasks.push(fn); } };
  const place = { cwd: "/repo", on: null };
  const t = { ...readMethods, context: {}, key: JSON.stringify(place), location: () => place,
    shown: () => true, folders: new Set(Array.from({ length: 100 }, (_, i) => "d" + i)),
    ensureIndex() {}, loadFolder: async (path) => reads.push(path), loadMarks: async () => {} };
  t.refresh(cx, new Set(["d3"]));
  t.context.dirty = new Set(["d7"]);
  for (let i = 0; i < 50; i++) t.scheduleWatch(cx, t.context);
  assert.equal(timers.length, 0);
  await Promise.all(tasks.splice(0).map(task => task(cx)));
  assert.equal(timers.length, 1);
  timers.shift()(cx);
  await Promise.all(tasks.splice(0).map(task => task(cx)));
  assert.deepEqual(reads, ["d3", "d7"]);
  t.scheduleWatch(cx, t.context);
  t.context = {};
  timers.shift()(cx);
  assert.equal(tasks.length, 0);
});

test("Git marks keep component order, rename boundaries and submodule precedence", async () => {
  const { parseStatus, holdsChange } = await import("../files/model.js");
  const marks = parseStatus(" M src-more/a\0R  src/z\0src/old\0?? src/a\0 M src\0!! ignored/\0", "/r", ["src/z"]);
  assert.deepEqual(Object.keys(marks), ["/r/ignored", "/r/src", "/r/src/a", "/r/src/z", "/r/src-more/a"]);
  assert.equal(marks["/r/src/z"].kind, "submodule");
  assert.equal(holdsChange(marks, "/r/src").kind, "untracked");
});

test("repeated Git status reuses marks until status or submodule paths change", async () => {
  let text = " M file\0", paths = "", parses = 0;
  const { readMethods } = load("files/reads.js", "readMethods", {
    panelStatus, exec: async () => ({ code: 0, stdout: paths }),
    parseStatus(raw, top, modules) { parses++; return { raw, top, modules }; },
  });
  const git = async (args) => ({ code: 0, stdout: args[0] === "rev-parse" ? "/repo \n/git\n/git\n" : text });
  const t = { ...readMethods, current: () => true, git: { git } };
  await t.loadMarks("/repo ");
  await t.loadMarks("/repo ");
  assert.equal(parses, 1);
  assert.equal(t.marks.top, "/repo ");
  text = "?? file\0";
  await t.loadMarks("/repo ");
  paths = "submodule.lib.path lib\n";
  await t.loadMarks("/repo ");
  assert.equal(parses, 3);
  assert.equal(t.marks.modules[0], "lib");
});

test("panel halves share one scan, keep ignored entries out of Changes and isolate hosts", async () => {
  let scans = 0;
  const panel = { git: async (args) => {
    if (args[0] === "rev-parse") return { code: 0, stdout: "/repo\n/git\n/git\n" };
    scans++;
    return { code: 0, stdout: "!! cache/\0?? new\0 M tracked\0" };
  }};
  const files = panelStatus(panel, "files", "/repo", null);
  const changes = panelStatus(panel, "changes", "/repo", null);
  assert.equal(files, changes);
  const { status } = await changes;
  assert.equal(scans, 1);
  let live = 0, peak = 0;
  const git = async (args) => {
    assert.ok(["diff", "rev-parse"].includes(args[0]));
    peak = Math.max(peak, ++live);
    await Promise.resolve();
    live--;
    return { code: 0, stdout: "" };
  };
  const result = await readStatus(git, null, status);
  assert.deepEqual(result.files.map(f => f.path).sort(), ["new", "tracked"]);
  assert.equal(peak, 3);
  await panelStatus(panel, "files", "/repo", null);
  await panelStatus(panel, "changes", "/repo", "remote");
  await panelStatus(panel, "files", "/other", "remote");
  await panelStatus(panel, "files", "/other", "remote");
  assert.equal(scans, 5);
});

test("native reads skip .git, keep an overflow entry and use the bounded fallback on host limits", async () => {
  const calls = [];
  let oversizedReads = 0;
  const { directory } = load("files/reads.js", "directory", {
    PER_FOLDER: 2, window: () => ({ platform: "macos" }),
    readdir: async (path) => {
      if (path === "/large") oversizedReads++;
      if (path === "/large") throw Error("exceeded the 10000-entry or 1048576-name-byte fs.readdir limit");
      return [".git", "src", "app", "docs", "x"].map(name => ({ name, isDirectory: () => name === "src" }));
    },
    pickListing: (path) => ({ program: "sh", args: [path] }),
    exec: async (_, [path]) => { calls.push(path); return {code: 0, stdout: "d\0folder\0"}; },
  });
  const result = await directory("/repo");
  assert.equal(result.length, 3);
  assert.equal(result[0].name, "src");
  assert.equal(result[0].dir, true);
  assert.equal((await directory("/large"))[0].name, "folder");
  await directory("/large");
  assert.equal(oversizedReads, 1);
  await directory("/repo", "remote");
  assert.deepEqual(calls, ["/large", "/large", "/repo"]);
});

test("collapsed folders and recent projects show cached rows before revalidation", async () => {
  const { readMethods } = load("files/reads.js", "readMethods", {
    PER_FOLDER: 500, TOTAL_ROWS: 5000, sortEntries: (list) => list, window: () => ({}),
    readdir: async () => [{ name: "fresh", isDirectory: () => false }],
  });
  const tasks = [];
  const cx = { timer: { after() {} }, notify() {}, spawn(fn) { tasks.push(fn); } };
  const place = { cwd: "/repo", on: null, space: "s" };
  const t = { ...readMethods, key: JSON.stringify(place), root: place.cwd, saved: new Map(),
    context: {}, folders: new Set(["src"]), folderReads: new Map(), current: () => true,
    folderLists: new Map([["", [{ name: "src", dir: true }]], ["src", [{ name: "old", dir: false }]]]),
    location: () => place, watch() {}, ensureIndex() {} };
  t.toggleFolder("src", cx);
  assert.ok(!t.entries.has("src"));
  t.toggleFolder("src", cx);
  assert.equal(t.entries.get("src")[0].name, "old");
  await tasks.shift()(cx);
  assert.equal(t.entries.get("src")[0].name, "fresh");
  t.saveTree();
  t.key = "elsewhere";
  t.folders = new Set();
  t.folderLists = new Map();
  t.refresh(cx);
  assert.equal(t.entries.get("src")[0].name, "fresh");
  assert.equal(tasks.length, 2);
  for (let i = 0; i < 50; i++) {
    t.key = "p" + i;
    t.saveTree();
    t.folderLists.set("closed" + i, []);
  }
  t.cacheClosed();
  assert.equal(t.folderLists.size, 18);
  assert.equal(t.saved.size, 8);
});

test("directory links are corrected in one batch and a stale result cannot overwrite a newer listing", async () => {
  const timers = [], tasks = [];
  const cx = { timer: { after: (_, fn) => timers.push(fn) }, notify() {}, spawn: (fn) => { tasks.push(fn); } };
  const { readMethods } = load("files/reads.js", "readMethods", {
    window: () => ({platform:"macos"}),
    exec: async (cmd) => {
      assert.equal(cmd, "ls");
      return {code: 0, stdout: "/repo/a/link/\n/repo/b/link/\n"};
    },
  });
  const t = { ...readMethods, context: {}, root: "/repo", folderLists: new Map(), allocateEntries() {} };
  for (const path of ["a", "b"]) {
    const list = [{ name: "link", dir: false }];
    t.folderLists.set(path, list);
    t.checkLinks(path, list, t.context, cx);
  }
  assert.equal(timers.length, 1);
  timers[0](cx);
  t.folderLists.set("b", []);
  await tasks[0](cx);
  assert.equal(t.folderLists.get("a")[0].dir, true);
  assert.equal(t.folderLists.get("b").length, 0);
});

test("refresh bounds parallelism, publishes each batch once and stops on a project change", async () => {
  for (const [on, width] of [[null, 4], ["remote", 2]]) {
    let peak = 0, running = 0, builds = 0;
    const folders = new Set(Array.from({ length: 10 }, (_, i) => String(i)));
    const t = { ...readMethods, on, folders, context: {}, allocateEntries() { builds++; },
      async loadFolder() {
        peak = Math.max(peak, ++running);
        await Promise.resolve();
        running--;
        return true;
      } };
    await t.readFolders([...folders], t.context, { notify() {} });
    assert.equal(peak, width);
    assert.equal(builds, Math.ceil(10 / width));
    const old = t.context;
    t.context = {};
    peak = 0;
    await t.readFolders([...folders], old, {});
    assert.equal(peak, 0);
  }
});

test("switching projects cancels outstanding reads, timers and the watch", () => {
  const calls = [];
  const task = (id) => ({ cancel: () => calls.push(id), is_done: () => false });
  const t = { ...readMethods, context: {}, hoverTask: task("hover"), watchRequest: task("watch"), reindexLater: task("index") };
  t.spawnRead({ spawn: () => task("listing") }, () => {});
  t.cancelReads();
  assert.deepEqual(calls, ["watch", "hover", "index", "listing"]);
  assert.equal(t.context.tasks.size, 0);
});

test("paging reveals the next range past the former tree cap", async () => {
  const { readMethods } = load("files/reads.js", "readMethods", {
    PER_FOLDER: 2, TOTAL_ROWS: 5, sortEntries: (list) => list, window: () => ({}),
    readdir: async () => Array.from({ length: 6 }, (_, i) => ({ name: String(i), isDirectory: () => true })),
  });
  const t = { ...readMethods, context: {}, root: "/repo", folders: new Set(), folderReads: new Map(),
    folderLists: new Map(), entries: new Map(), pageSizes: new Map(), current: () => true };
  const tasks = [];
  const cx = { notify() {}, spawn(fn) { tasks.push(fn); } };
  await t.loadFolder("", t.root, null, t.context, cx);
  for (const expected of [2, 4]) {
    assert.equal(t.entries.get("").length, expected);
    assert.ok(t.more.has(""));
    t.moreEntries("", cx);
    await tasks.shift()(cx);
  }
  assert.equal(t.entries.get("").length, 6);
  assert.equal(t.more.size, 0);
});

test("watch updates respect literal Git paths, removals, stable search caches and ignore changes", async () => {
  const { indexOf } = await import("../files/filter.js");
  let stdout = "src/[x]\0";
  const { updateIndex } = load("files/reads.js", "updateIndex", {
    indexOf,
    exec: async (cmd, args) => {
      assert.equal(cmd, "git");
      assert.ok(args.includes("--literal-pathspecs"));
      return {code: 0, stdout: args.includes("--deleted") ? "" : stdout};
    },
  });
  const index = {git: true, files: ["src/[x]", "other"], dirs: ["src"]};
  const run = name => updateIndex("/repo", null, index, new Set(["/repo/" + name]));
  assert.equal(await run("src/[x]"), index);
  stdout = "src/new\0";
  assert.deepEqual((await run("src")).files, ["other", "src/new"]);
  stdout = "";
  assert.deepEqual((await run("src/[x]")).files, ["other"]);
  assert.equal(await run(".gitignore"), null);
  assert.equal(await run(".git/index"), null);
});

test("restored tree state has safe relative names and no file listings", () => {
  let text;
  const { readTrees, storeTrees } = load("files/state.js", "readTrees, storeTrees", {
    localStorage: { getItem: () => text, setItem: (_, value) => { text = value; } },
  });
  storeTrees(new Map(), { key: "project", treeRow: 8, folders: new Set(["src", "../private", "/tmp", ".git", "src/a"]),
    folderLists: new Map([["src", ["secret-file"]]]), pageSizes: new Map([["src", 1000]]) });
  assert.ok(!text.includes("secret-file"));
  const state = readTrees().get("project");
  assert.deepEqual([...state.folders], ["src", "src/a"]);
  assert.equal(state.row, 8);
  assert.equal(state.pageSizes.get("src"), 1000);
  text = "{";
  assert.equal(readTrees().size, 0);
});
