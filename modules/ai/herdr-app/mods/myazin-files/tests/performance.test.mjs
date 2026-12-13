import { kindOf, DRAWN } from "../files/kinds.js";
// Run with node --test tests/performance.test.mjs. Timings are diagnostic.
// The assertions use work counts so slower machines have the same limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { load } from "./load.mjs";
import { PER_FOLDER, TOTAL_ROWS, sortEntries } from "../files/model.js";
import { checkGutter } from "../files/gutter.js";

function fixture() {
  const { readMethods } = load("files/reads.js", "readMethods", { PER_FOLDER, TOTAL_ROWS, sortEntries });
  const { treeMethods } = load("views/tree.js", "treeMethods", { TOTAL_ROWS, armed: () => false });
  const root = Array.from({ length: 100 }, (_, i) => ({ name: "d" + i, dir: true }));
  const folderLists = new Map([["", root]]);
  for (const { name } of root)
    folderLists.set(name, Array.from({ length: 49 }, (_, i) => ({ name: i + ".js", dir: false })));
  const tree = { ...readMethods, ...treeMethods, folderLists, folders: new Set(root.map(r => r.name)),
    dotfiles: true, filterText: () => "" };
  tree.allocateEntries();
  return tree;
}

test("one changed folder in a 5000-row tree rebuilds only its 49 child rows", (t) => {
  const tree = fixture();
  const first = tree.visibleRows();
  assert.equal(first.length, 5000);
  const old = tree.folderLists.get("d5");
  const mutate = (i) => {
    tree.folderLists.set("d5", [{ name: i + ".ts", dir: false }, ...old.slice(1)]);
    tree.allocateEntries();
    return tree.visibleRows();
  };
  const next = mutate(0);
  const rebuilt = next.filter((row, i) => first[i] !== row);
  assert.equal(rebuilt.length, 49);
  assert.ok(rebuilt.every(row => row.relative.startsWith("d5/")));
  assert.ok(first.some(row => row.relative === "d5/0.js"));
  assert.ok(next.some(row => row.relative === "d5/0.ts"));
  const times = [];
  for (let i = 0; i < 51; i++) {
    const start = performance.now();
    mutate(i + 1);
    times.push(performance.now() - start);
  }
  t.diagnostic("Median folder update and row assembly: " + times.sort((a, b) => a - b)[25].toFixed(3) + " ms");
});

test("insertion, collapse and dotfiles keep neighbours stable and preserve row order", () => {
  const tree = fixture();
  const original = tree.visibleRows();
  tree.folders.delete("d0");
  tree.allocateEntries();
  assert.equal(tree.visibleRows().length, original.length - 49);
  tree.folderLists.set("d1", [{ name: ".hidden", dir: false }, ...tree.folderLists.get("d1")]);
  tree.allocateEntries();
  const visible = tree.visibleRows();
  assert.equal(visible.length, original.length - 48);
  assert.equal(visible.at(-1), original.at(-1));
  assert.equal(visible[2].relative, "d1/.hidden");
  tree.dotfiles = false;
  assert.equal(tree.visibleRows().length, original.length - 49);
});

test("30 idle file polls require four Git checks, with immediate updates on text or Git changes", async () => {
  let checks = 0;
  const view = { file: { path: "/repo/file", root: "/repo" }, gutterOn: true, hunks: [] };
  const pending = [];
  const cx = { spawn(fn) { pending.push(fn(cx)); }, notify() {} };
  const read = async () => { checks++; return { hunks: [] }; };
  const poll = async (now, text = "one", event = null) => {
    checkGutter(view, cx, text, event, read, now);
    await Promise.all(pending.splice(0));
  };
  for (let ms = 0; ms < 60000; ms += 2000) await poll(ms);
  assert.equal(checks, 4);
  await poll(60000, "two");
  await poll(60100, "two", 1);
  assert.equal(checks, 6);
  const copy = { ...view, gutterCheck: null };
  checkGutter(copy, cx, "two", 1, read, 60200);
  assert.equal(checks, 6);
  copy.file = { ...view.file, on: "other" };
  checkGutter(copy, cx, "two", 1, read, 60400);
  await Promise.all(pending);
  assert.equal(checks, 7);
});

test("edits during a Git read coalesce into one trailing check", async () => {
  const view = { file: { path: "/repo/slow", root: "/repo" }, gutterOn: true, hunks: [] };
  const tasks = [];
  const cx = { spawn(fn) { tasks.push(fn); }, notify() {} };
  const read = async () => ({ hunks: [] });
  for (const text of ["a", "ab", "abc"]) checkGutter(view, cx, text, null, read);
  assert.equal(tasks.length, 1);
  while (tasks.length) await tasks.shift()(cx);
  assert.equal(view.gutterCheck.text, "abc");
});

test("the sidebar's static import graph excludes the editor, Lezer and media previews", (t) => {
  const modules = new Set();
  let bytes = 0;
  function walk(url) {
    if (modules.has(url.href)) return;
    modules.add(url.href);
    const source = readFileSync(url, "utf8");
    bytes += Buffer.byteLength(source);
    for (const [, path] of source.matchAll(/^(?:import|export)\s+(?:[^;]*?\s+from\s+)?["'](\.[^"']+)["']/gm))
      walk(new URL(path, url));
  }
  walk(new URL("../main.js", import.meta.url));
  assert.ok(modules.size > 20);
  assert.ok(![...modules].some(path => /\/(?:editor\/|vendor\/lezer\.js|files\/(?:table|html|markup|svg|picture|remote-media)\.js|views\/(?:editor|live|previews)\.js)/.test(path)));
  t.diagnostic("Static JS graph: " + modules.size + " modules, " + bytes + " bytes");
});

test("the virtual tree can reach the last file beyond 5000 entries", () => {
  const tree = fixture();
  for (const dir of tree.folders) {
    const list = tree.folderLists.get(dir);
    list.push(...Array.from({ length: 51 }, (_, i) => ({ name: "extra-" + i, dir: false })));
  }
  tree.allocateEntries();
  const rows = tree.visibleRows();
  assert.equal(rows.length, 10100);
  assert.equal(rows.at(-1).relative, "d99/extra-9");
});

test("Markdown scans its image references once per version and rendering mode", () => {
  let images = 0, blocks = 0;
  const { viewerMethods } = load("views/viewer.js", "viewerMethods", { kindOf, DRAWN,
    parentOf: () => "/repo",
    markdownImages() { images++; return []; },
    markdownBlocks() { blocks++; return []; },
  });
  const view = { ...viewerMethods, file: { path: "/repo/file.md" }, text: "one", showsPreview: () => false };
  for (let i = 0; i < 30; i++) view.markdownSources();
  assert.equal(images, 1);
  view.text = "two";
  view.markdownSources();
  assert.equal(images, 2);
  view.showsPreview = () => true;
  view.markdownSources();
  view.markdownSources();
  assert.equal(blocks, 1);
  view.file = { path: "/repo/sub/file.md" };
  view.markdownSources();
  assert.equal(blocks, 2);
});

test("a stale Git response cannot mark a different file", async () => {
  const tasks = [];
  const view = { gutterOn: true, hunks: [], file: { path: "/repo/first" } };
  const cx = { spawn(fn) { tasks.push(fn); }, notify() { assert.fail("stale redraw"); } };
  checkGutter(view, cx, "a", null, async () => ({ hunks: [{ line: 42 }] }));
  view.file = { path: "/repo/next" };
  await tasks[0](cx);
  assert.deepEqual(view.hunks, []);
  assert.equal(view.gutterCheck, undefined);
});
