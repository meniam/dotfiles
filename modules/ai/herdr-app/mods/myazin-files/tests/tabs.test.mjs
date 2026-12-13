import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STORE, MAX_TABS, activate, activeTab, allTabs, closeTab, emptyLayout, findFile, keepTab, moveTab,
  openTab, pinTab, readStore, serializeLayout, splitLayout, unsplit, updateTab, validateLayout, writeStore,
} from "../files/tabs.js";

const f = (name, on = null) => ({ path: `/repo/${name}`, root: "/repo", on });
const names = (layout, side = 0) => layout.sides[side].tabs.map((t) => t.file.path.slice(6) + (t.preview ? "?" : "") + (t.pinned ? "!" : ""));

test("a single click previews, the next click replaces the preview, a double click keeps it", () => {
  let l = openTab(emptyLayout(), f("a")).layout;
  assert.deepEqual(names(l), ["a?"]);
  const second = openTab(l, f("b"));
  assert.equal(second.replaced, l.sides[0].tabs[0].id);
  l = second.layout;
  assert.deepEqual(names(l), ["b?"]);
  l = openTab(l, f("b"), { keep: true }).layout;
  assert.deepEqual(names(l), ["b"]);
  l = openTab(l, f("c")).layout;
  assert.deepEqual(names(l), ["b", "c?"]);
  // Already open: its tab, no new one.
  const again = openTab(l, f("b"));
  assert.equal(again.created, false);
  assert.equal(activeTab(again.layout).file.path, "/repo/b");
  assert.deepEqual(names(again.layout), ["b", "c?"]);
});

test("a preview tab with unsaved edits is not replaced", () => {
  let l = openTab(emptyLayout(), f("a")).layout;
  l = openTab(l, f("b"), { canReplace: () => false }).layout;
  assert.deepEqual(names(l), ["a", "b?"]);
  assert.equal(allTabs(l).filter((t) => t.preview).length, 1);
});

test("the same path on another machine is another file", () => {
  let l = openTab(emptyLayout(), f("a"), { keep: true }).layout;
  l = openTab(l, f("a", "box"), { keep: true }).layout;
  assert.equal(allTabs(l).length, 2);
  assert.ok(findFile(l, f("a", "box")));
});

test("pinned tabs stay first and keep their order through moves", () => {
  let l = emptyLayout();
  for (const n of ["a", "b", "c", "d"]) l = openTab(l, f(n), { keep: true }).layout;
  const id = (n) => findFile(l, f(n)).tab.id;
  l = pinTab(l, id("c"));
  l = pinTab(l, id("a"));
  assert.deepEqual(names(l), ["c!", "a!", "b", "d"]);
  // An unpinned tab can't go before the pinned ones, a pinned one can't leave them.
  l = moveTab(l, id("d"), 0, 0);
  assert.deepEqual(names(l), ["c!", "a!", "d", "b"]);
  l = moveTab(l, id("c"), 0, 4);
  assert.deepEqual(names(l), ["a!", "c!", "d", "b"]);
  l = pinTab(l, id("a"), false);
  assert.deepEqual(names(l), ["c!", "a", "d", "b"]);
  // Pinning keeps a preview tab.
  l = openTab(l, f("e")).layout;
  l = pinTab(l, id("e"));
  assert.deepEqual(names(l), ["c!", "e!", "a", "d", "b"]);
});

test("split moves the active tab to a new side, drags cross sides, an empty side closes", () => {
  let l = emptyLayout();
  for (const n of ["a", "b", "c"]) l = openTab(l, f(n), { keep: true }).layout;
  const id = (n) => findFile(l, f(n)).tab.id;
  l = splitLayout(l, "right");
  assert.equal(l.split, "right");
  assert.deepEqual(names(l, 0), ["a", "b"]);
  assert.deepEqual(names(l, 1), ["c"]);
  assert.equal(l.focus, 1);
  // A file open on the other side is reused, not opened twice.
  const reuse = openTab(l, f("a"));
  assert.equal(reuse.created, false);
  assert.equal(reuse.layout.focus, 0);
  l = moveTab(l, id("a"), 1, 0);
  assert.deepEqual(names(l, 1), ["a", "c"]);
  assert.equal(activeTab(l, 0).file.path, "/repo/b");
  l = splitLayout(l, "down");
  assert.equal(l.split, "down");
  l = moveTab(l, id("b"), 1, 2);
  assert.equal(l.sides.length, 1);
  assert.equal(l.split, null);
  assert.deepEqual(names(l), ["a", "c", "b"]);
});

test("splitting a single tab opens an empty side that takes the next file", () => {
  let l = openTab(emptyLayout(), f("a"), { keep: true }).layout;
  l = splitLayout(l, "down");
  assert.deepEqual(names(l, 1), []);
  l = openTab(l, f("b")).layout;
  assert.deepEqual(names(l, 1), ["b?"]);
  assert.deepEqual(names(l, 0), ["a"]);
});

test("closing picks the right neighbour and unsplit merges sides", () => {
  let l = emptyLayout();
  for (const n of ["a", "b", "c"]) l = openTab(l, f(n), { keep: true }).layout;
  const id = (n) => findFile(l, f(n)).tab.id;
  l = openTab(l, f("b")).layout;
  l = closeTab(l, id("b"));
  assert.equal(activeTab(l).file.path, "/repo/c");
  l = closeTab(l, id("c"));
  assert.equal(activeTab(l).file.path, "/repo/a");
  l = openTab(l, f("p"), { keep: true }).layout;
  l = splitLayout(l, "right");
  l = openTab(l, f("q")).layout;
  assert.deepEqual(names(l, 1), ["p", "q?"]);
  const merged = unsplit(l);
  assert.deepEqual(names(merged), ["a", "p", "q?"]);
  assert.equal(activeTab(merged).file.path, "/repo/q");
});

test("tab view modes update and survive serialisation, file contents never do", () => {
  let l = openTab(emptyLayout(), f("a.md"), { keep: true }).layout;
  const tab = allTabs(l)[0];
  l = updateTab(l, tab.id, { view: { markdown: "code", editing: true, side: true, text: "secret" }, text: "secret" });
  const saved = serializeLayout(l);
  assert.doesNotMatch(JSON.stringify(saved), /secret/);
  const back = validateLayout(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(allTabs(back)[0].view, { markdown: "code", editing: true, side: true });
  l = keepTab(l, tab.id);
  assert.equal(allTabs(l)[0].preview, false);
});

test("a saved layout is validated field by field", () => {
  assert.equal(validateLayout(null), null);
  assert.equal(validateLayout({ v: 2, sides: [] }), null);
  const tab = (id, path, extra = {}) => ({ id, file: { path, root: "/repo", on: null }, ...extra });
  const raw = {
    v: 1,
    split: "right",
    focus: 1,
    sides: [
      {
        active: "tb",
        tabs: [
          tab("ta", "/repo/a", { preview: true }),
          tab("tb", "/repo/b", { pinned: true, preview: true }),
          tab("tc", "relative/path"),
          tab("td", "/repo/../etc/passwd"),
          tab("Bad id", "/repo/e"),
          tab("ta", "/repo/dupe-id"),
          tab("tf", "/repo/a"),
          tab("tg", "/repo/g", { preview: true }),
          { id: "th", file: { path: "/repo/h", root: "/elsewhere", on: 7 } },
          { id: "ti", file: { path: "/repo/i", root: "/elsewhere", on: "box" }, view: { markdown: "evil", editing: "yes" } },
        ],
      },
      { active: "zz", tabs: [tab("tj", "/repo/j")] },
      { active: null, tabs: [tab("tk", "/repo/k")] },
    ],
  };
  const l = validateLayout(raw);
  assert.deepEqual(l.sides[0].tabs.map((t) => t.id), ["tb", "ta", "tg", "ti"]);
  assert.equal(l.sides[0].tabs[0].preview, false);
  assert.equal(l.sides[0].tabs.filter((t) => t.preview).length, 1);
  assert.equal(l.sides[0].tabs[3].file.root, "/repo");
  assert.deepEqual(l.sides[0].tabs[3].view, {});
  assert.equal(l.sides.length, 2);
  assert.equal(l.sides[1].active, "tj");
  assert.equal(l.focus, 1);
  const many = { v: 1, sides: [{ tabs: Array.from({ length: MAX_TABS + 10 }, (_, i) => tab(`t${i}`, `/repo/${i}`)) }] };
  assert.equal(validateLayout(many).sides[0].tabs.length, MAX_TABS);
  const oneSide = validateLayout({ v: 1, split: "down", sides: [{ tabs: [] }, { tabs: [tab("tz", "/repo/z")] }] });
  assert.equal(oneSide.split, null);
  assert.equal(oneSide.sides.length, 1);
});

test("the store is bounded by viewers and size, newest kept, bad entries dropped", () => {
  let store = readStore("not json");
  assert.deepEqual(store, {});
  const layout = openTab(emptyLayout(), f("a"), { keep: true }).layout;
  for (let i = 0; i < 60; i++) store = writeStore(store, `v${i}`, "s", layout, i).store;
  assert.equal(Object.keys(store).length, 48);
  assert.ok(store.v59 && !store.v0);
  const big = { v: 1, sides: [{ tabs: Array.from({ length: MAX_TABS }, (_, i) => ({ id: `t${i}`, file: { path: `/r/${"x".repeat(1000)}${i}`, root: "/r" } })) }] };
  let s2 = {};
  let text = "";
  for (let i = 0; i < 20; i++) ({ store: s2, text } = writeStore(s2, `v${i}`, null, validateLayout(big), i));
  assert.ok(text.length <= MAX_STORE);
  assert.ok(s2.v19);
  const parsed = readStore(JSON.stringify({ "../x": { layout: serializeLayout(layout) }, vok: { at: "x", layout: serializeLayout(layout) }, vbad: { layout: { v: 1, sides: [] } } }));
  assert.deepEqual(Object.keys(parsed), ["vok"]);
  assert.equal(parsed.vok.at, 0);
  // An empty layout is forgotten.
  assert.equal(writeStore(store, "v59", "s", emptyLayout()).store.v59, undefined);
});

test("split keeps a pinned tab pinned, one preview per side survives drags and unsplit", () => {
  let l = emptyLayout();
  for (const n of ["a", "b"]) l = openTab(l, f(n), { keep: true }).layout;
  const id = (n) => findFile(l, f(n)).tab.id;
  l = pinTab(l, id("b"));
  l = activate(l, id("b"));
  l = splitLayout(l, "right");
  assert.deepEqual(names(l, 1), ["b!"]);
  l = openTab(l, f("p"), { side: 0 }).layout;
  l = openTab(l, f("q"), { side: 1 }).layout;
  assert.deepEqual(names(l, 0), ["a", "p?"]);
  assert.deepEqual(names(l, 1), ["b!", "q?"]);
  const dragged = moveTab(l, id("q"), 0, 2);
  assert.deepEqual(names(dragged, 0), ["a", "p?", "q"]);
  assert.equal(allTabs(dragged).filter((t) => t.preview).length, 1);
  const merged = unsplit(l);
  assert.deepEqual(names(merged), ["b!", "a", "p?", "q"]);
  assert.equal(allTabs(merged).length, allTabs(l).length);
});

test("at the limit a new file is refused and no tab closes, but the preview still swaps", () => {
  let l = emptyLayout();
  for (let i = 0; i < MAX_TABS - 1; i++) l = openTab(l, f(`k${i}`), { keep: true }).layout;
  l = openTab(l, f("p")).layout;
  assert.equal(allTabs(l).length, MAX_TABS);
  const swap = openTab(l, f("q"));
  assert.equal(swap.full, undefined);
  assert.ok(swap.replaced);
  assert.equal(allTabs(swap.layout).length, MAX_TABS);
  const kept = keepTab(l, findFile(l, f("p")).tab.id);
  const refused = openTab(kept, f("new"), { keep: true });
  assert.equal(refused.full, true);
  assert.equal(refused.layout, kept);
  // A preview with unsaved edits can't swap either: refused, and nothing changed.
  const dirty = openTab(l, f("new"), { canReplace: () => false });
  assert.equal(dirty.full, true);
  assert.equal(dirty.layout, l);
});

test("an oversized saved layout keeps its active and pinned tabs", () => {
  const tabs = Array.from({ length: 45 }, (_, i) => ({ id: `t${i}`, file: { path: `/repo/${i}`, root: "/repo" }, ...(i === 2 ? { pinned: true } : {}) }));
  const l = validateLayout({ v: 1, sides: [{ active: "t44", tabs }] });
  assert.equal(allTabs(l).length, MAX_TABS);
  assert.equal(l.sides[0].active, "t44");
  assert.ok(findFile(l, { path: "/repo/2" }).tab.pinned);
  assert.equal(activeTab(l).id, "t44");
});

test("one huge layout is trimmed to fit the store, active tab kept", () => {
  // Path and root near MAX_PATH each: 40 tabs come to about 320 000 characters.
  const root = `/${"r".repeat(3000)}`;
  const long = (i) => `${root}/${"y".repeat(1000)}${i}`;
  const tabs = Array.from({ length: MAX_TABS }, (_, i) => ({ id: `t${i}`, file: { path: long(i), root } }));
  assert.ok(JSON.stringify(tabs).length > MAX_STORE);
  const layout = validateLayout({ v: 1, sides: [{ active: "t39", tabs }] });
  const { store, text } = writeStore({}, "vbig", null, layout);
  assert.ok(text.length <= MAX_STORE);
  const back = readStore(text).vbig;
  assert.equal(back.layout.sides[0].active, "t39");
  assert.ok(back.layout.sides[0].tabs.length < MAX_TABS);
  assert.ok(store.vbig);
});
