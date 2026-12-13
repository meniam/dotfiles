import { test } from "node:test";
import assert from "node:assert/strict";
import { foldersTo } from "../files/filter.js";
import { PER_FOLDER, TOTAL_ROWS, sortEntries } from "../files/model.js";
import { load } from "./load.mjs";

function registry() {
  const state = new Map();
  const runs = [];
  const space = { id: "s1", active: true, tabs: [{ id: "t-other", active: true }, { id: "t-a" }, { id: "t-b" }] };
  const bindings = {
    shared: (k) => state.get(k),
    setShared: (k, v) => state.set(k, v),
    run: (...args) => runs.push(args),
    spaces: () => [space],
    panes: () => [{ tab: "t-a", mod: "myazin-files" }, { tab: "t-b", mod: "myazin-files" }],
    baseName: (p) => p.slice(p.lastIndexOf("/") + 1),
    diffTabIn: () => null,
    Date,
    Math,
    Object,
    Array,
    Boolean,
  };
  const mod = load("actions/open.js", "openMethods, pickViewer, OPENED", bindings);
  return { mod, state, runs, space, opener: Object.create(mod.openMethods) };
}

const file = (name) => ({ path: `/repo/${name}`, root: "/repo", on: null });

test("a click goes to the viewer holding the file, else the shown one, else the one used last", () => {
  const r = registry();
  r.state.set("myazin-files.viewers", {
    va: { space: "s1", tab: "t-a", files: [file("x")], file: file("x"), usedAt: 10 },
    vb: { space: "s1", tab: "t-b", files: [file("y")], file: file("y"), usedAt: 20 },
  });
  r.opener.openFile(file("x"));
  let viewers = r.state.get("myazin-files.viewers");
  assert.equal(viewers.va.asks.length, 1);
  assert.equal(viewers.va.asks[0].keep, false);
  assert.equal(JSON.stringify(r.runs.at(-1)), JSON.stringify(["tab.select", { id: "t-a" }]));
  // Not open anywhere: the viewer used last.
  r.opener.openFile(file("z"));
  viewers = r.state.get("myazin-files.viewers");
  assert.equal(viewers.vb.asks.at(-1).file.path, "/repo/z");
  // A double click follows with keep, its time after the click's.
  r.opener.keepFile(file("z"));
  viewers = r.state.get("myazin-files.viewers");
  const asks = viewers.vb.asks;
  assert.equal(asks.at(-1).keep, true);
  assert.ok(asks.at(-1).at > asks.at(-2).at);
  // The viewer on screen wins over the one used last.
  r.space.tabs[0].active = false;
  r.space.tabs[1].active = true;
  r.opener.openFile(file("w"));
  assert.equal(r.state.get("myazin-files.viewers").va.asks.at(-1).file.path, "/repo/w");
});

test("asks on an entry stay bounded", () => {
  const r = registry();
  r.state.set("myazin-files.viewers", { va: { space: "s1", tab: "t-a", files: [] } });
  for (let i = 0; i < 30; i++) r.opener.openFile(file(`f${i}`));
  const asks = r.state.get("myazin-files.viewers").va.asks;
  assert.equal(asks.length, 8);
  assert.equal(asks.at(-1).file.path, "/repo/f29");
});

test("with no viewer in the space a viewer tab opens with the file", () => {
  const r = registry();
  r.opener.openFile(file("a"));
  const [command, args] = r.runs.at(-1);
  assert.equal(command, "tab.new");
  assert.equal(args.props.mode, "viewer");
  assert.equal(args.props.file.path, "/repo/a");
  const entry = r.state.get("myazin-files.viewers")[args.props.viewer];
  assert.equal(entry.preview, true);
});

test("a doc's links open in its own host", () => {
  const r = registry();
  const opened = [];
  const doc = Object.assign(Object.create(r.mod.openMethods), { embedded: "vh", docOpen: (f, keep) => opened.push([f.path, keep]) });
  doc.openFile(file("n.md"));
  assert.deepEqual(opened, [["/repo/n.md", false]]);
  assert.equal(r.runs.length, 0);
});

// The tree's side of Reveal in Files: the real reads (paging included) and rows, over a
// folder tree in memory. `fs` maps a folder's path to its names; a name ending in "/" is a
// folder.
function tree(fs, { root = "/repo", dotfiles = false } = {}) {
  const state = new Map();
  const reads = [];
  const readdir = async (path) => {
    reads.push(path);
    if (!(path in fs)) throw Object.assign(Error("missing"), { code: "ENOENT" });
    return fs[path].map((name) => ({ name: name.replace(/\/$/, ""), isDirectory: () => name.endsWith("/") }));
  };
  const { readMethods } = load("files/reads.js", "readMethods", { PER_FOLDER, TOTAL_ROWS, sortEntries, readdir, window: () => ({ platform: "macos" }) });
  const { treeMethods } = load("views/tree.js", "treeMethods", { TOTAL_ROWS, armed: () => false });
  const { fileOpMethods } = load("actions/fileops.js", "fileOpMethods", {
    shared: (k) => state.get(k),
    setShared: (k, v) => state.set(k, v),
    foldersTo,
    PER_FOLDER,
    exec: async () => ({ code: 0, stdout: "" }),
    run() {},
    window: () => ({}),
    InputState: {},
    Date,
    Math,
    String,
  });
  const said = [];
  const view = Object.assign(Object.create({ ...readMethods, ...treeMethods, ...fileOpMethods }), {
    root,
    on: null,
    part: "files",
    dotfiles,
    folders: new Set(),
    folderLists: new Map(),
    folderReads: new Map(),
    pageSizes: new Map(),
    entries: new Map(),
    context: { id: 1 },
    filterOpen: true,
    text: "query",
    filterText() { return this.text; },
    clearFilter() { this.text = ""; },
    treeFocus: { focus() { view.focused = true; } },
    current(context) { return context === this.context; },
    checkLinks() {},
    say(text) { said.push(text); },
    spawnRead(_cx, body) { this.task = body({ notify() {} }); },
  });
  return { state, view, said, reads };
}

const cx = { notify() {} };
const ask = (t, path, on = null, at = Date.now()) => t.state.set("myazin-files.reveal", { at, path, on });
const rows = (t) => t.view.visibleRows().map((r) => r.relative);

test("reveal opens every folder down to a nested file and puts the cursor on it", async () => {
  const t = tree({ "/repo": ["src/", "a.js"], "/repo/src": ["deep/"], "/repo/src/deep": ["er/"], "/repo/src/deep/er": ["file.js"] });
  ask(t, "/repo/src/deep/er/file.js");
  t.view.followReveal(cx);
  await t.view.task;
  assert.deepEqual([...t.view.folders], ["src", "src/deep", "src/deep/er"]);
  assert.ok(rows(t).includes("src/deep/er/file.js"));
  assert.equal(t.view.cursor, "src/deep/er/file.js");
  assert.equal(t.view.scrollTo, "src/deep/er/file.js");
  assert.equal(t.view.text, "");
  assert.equal(t.view.focused, true);
  assert.deepEqual(t.said, []);
  // Taken once.
  t.view.cursor = null;
  t.view.followReveal(cx);
  assert.equal(t.view.cursor, null);
});

test("hidden folders on the way show for the revealed file alone, dotfiles staying off", async () => {
  const t = tree({ "/repo": [".config/", ".env", "a.js"], "/repo/.config": ["app/", ".secret"], "/repo/.config/app": ["x.json", "y.json"] });
  ask(t, "/repo/.config/app/x.json");
  t.view.followReveal(cx);
  await t.view.task;
  const shown = rows(t);
  assert.ok(shown.includes(".config"));
  assert.ok(shown.includes(".config/app/x.json"));
  assert.ok(!shown.includes(".env"));
  assert.ok(!shown.includes(".config/.secret"));
  assert.equal(t.view.dotfiles, false);
  assert.equal(t.view.cursor, ".config/app/x.json");
});

test("a file past the first page reads more pages, bounded, and says when it gives up", async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `f${String(i).padStart(5, "0")}.txt`);
  const big = tree({ "/repo": ["big/"], "/repo/big": many(1200) });
  ask(big, "/repo/big/f01150.txt");
  big.view.followReveal(cx);
  await big.view.task;
  assert.equal(big.view.pageSizes.get("big"), PER_FOLDER * 3);
  assert.ok(rows(big).includes("big/f01150.txt"));
  assert.deepEqual(big.said, []);

  const huge = tree({ "/repo": ["huge/"], "/repo/huge": many(6000) });
  ask(huge, "/repo/huge/f05999.txt");
  huge.view.followReveal(cx);
  await huge.view.task;
  assert.equal(huge.view.pageSizes.get("huge"), PER_FOLDER * 10);
  assert.match(huge.said[0], /past the first 5000 entries of huge\. Use the filter/);
  assert.ok(huge.reads.filter((p) => p === "/repo/huge").length <= 11);

  const gone = tree({ "/repo": ["a.js"] });
  ask(gone, "/repo/missing.js");
  gone.view.followReveal(cx);
  await gone.view.task;
  assert.match(gone.said[0], /missing\.js isn't in the top folder any more/);
});

test("outside the root or on another machine: said once the panel had time to move", () => {
  const t = tree({ "/other": [] }, { root: "/other" });
  ask(t, "/repo/a.js");
  t.view.followReveal(cx);
  assert.deepEqual(t.said, []);
  assert.equal(t.view.cursor, undefined);
  ask(t, "/repo/a.js", null, Date.now() - 2000);
  t.view.followReveal(cx);
  assert.match(t.said[0], /\/repo\/a\.js is outside \/other, the folder Files shows/);
  t.view.followReveal(cx);
  assert.equal(t.said.length, 1);
  const remote = tree({ "/repo": ["a.js"] });
  ask(remote, "/repo/a.js", "box", Date.now() - 2000);
  remote.view.followReveal(cx);
  assert.match(remote.said[0], /on another machine than \/repo/);
  assert.equal(remote.view.cursor, undefined);
  const odd = tree({ "/repo": [] });
  ask(odd, "/repo/x/../../etc");
  odd.view.followReveal(cx);
  assert.equal(odd.view.cursor, undefined);
});
