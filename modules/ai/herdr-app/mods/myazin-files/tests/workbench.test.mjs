import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as tabs from "../files/tabs.js";
import { load } from "./load.mjs";

// Seen in Herdr: an h_flex centres its children, and the sides (and the editor beside a
// Markdown preview) came out with no height, the code out of sight. Both rows stretch.
test("rows holding full-height views stretch their children", () => {
  const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.match(source("views/workbench.js"), /\(layout\.split === "down" \? v_flex\(\) : h_flex\(\)\)\.items_stretch\(\)\.id\("tabs-area"\)/);
  assert.match(source("views/viewer.js"), /h_flex\(\)\s*\.items_stretch\(\)\s*\.id\("viewer-side"\)/);
});

// The host's methods (views/workbench.js) with Herdr replaced by a registry in memory.
function setup({ entry = null, stored = null } = {}) {
  const sharedState = new Map();
  const storage = new Map();
  if (stored) storage.set("myazin-files.workbench", stored);
  const calls = { run: [], setShared: 0 };
  const shownTab = { id: "tab1" };
  const bindings = {
    ...tabs,
    div: () => ({}),
    h_flex: () => ({}),
    v_flex: () => ({}),
    run: (...args) => calls.run.push(args),
    shared: (key) => sharedState.get(key),
    setShared: (key, value) => {
      calls.setShared++;
      sharedState.set(key, value);
    },
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: shownTab.id, active: true }] }],
    theme: () => ({}),
    baseName: (p) => p.slice(p.lastIndexOf("/") + 1),
    viewerEntries: () => sharedState.get("myazin-files.viewers") ?? {},
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    console,
    Promise,
    JSON,
    Date,
    Math,
    Map,
    Set,
    Number,
    Array,
    Object,
    Boolean,
    String,
  };
  const mod = load("views/workbench.js", "workbenchMethods, tabRisk, docBusy, DOCS, HOSTS, STORE", bindings);
  if (entry) sharedState.set("myazin-files.viewers", { vhost: entry });
  const host = Object.assign(Object.create(mod.workbenchMethods), {
    viewerId: "vhost",
    viewerSpace: "s1",
    retryCleanup() {},
    claimTab() {},
    publishHead() {},
    viewerEntry() {
      return (sharedState.get("myazin-files.viewers") ?? {}).vhost ?? null;
    },
    setViewer(id, change) {
      const all = sharedState.get("myazin-files.viewers") ?? {};
      sharedState.set("myazin-files.viewers", { ...all, [id]: { ...all[id], ...change } });
    },
  });
  host.constructor = function Doc() {};
  const made = [];
  const cx = {
    notified: 0,
    notify() {
      this.notified++;
    },
    new(_cls, props) {
      const entity = { props, released: false, release() { this.released = true; } };
      made.push(entity);
      return entity;
    },
    timer: { every() {}, after() {} },
    focus_handle: () => ({ focused: 0, focus() { this.focused++; }, is_focused: () => false }),
    stop_propagation() {},
    write_to_clipboard() {},
  };
  return { mod, host, cx, made, sharedState, storage, calls, shownTab };
}

// A doc as the host sees it: the fields it reads, and close().
function fakeDoc(fields = {}) {
  return {
    closes: 0,
    docQueue: [],
    edFocus: { is_focused: () => false },
    codeFocus: { is_focused: () => false },
    close() {
      this.closes++;
      return this.closing ?? Promise.resolve();
    },
    ...fields,
  };
}

const file = (name) => ({ path: `/repo/${name}`, root: "/repo", on: null });
const tabOf = (host, name) => tabs.findFile(host.layout, file(name))?.tab;
const attach = (s, name, fields) => {
  const tab = tabOf(s.host, name);
  const doc = fakeDoc(fields);
  s.mod.DOCS.set(`vhost:${tab.id}`, doc);
  return doc;
};

test("a viewer from before file tabs comes back as one kept tab with its modes", () => {
  const s = setup({ entry: { file: file("a.md"), preview: false, editing: true, markdown: "code", tab: "tab1", space: "s1" } });
  s.host.initHost({ file: file("a.md") }, s.cx);
  const tab = tabs.allTabs(s.host.layout)[0];
  assert.equal(tab.file.path, "/repo/a.md");
  assert.equal(tab.preview, false);
  assert.deepEqual({ ...tab.view }, { markdown: "code", editing: true });
  // A doc is made for the active tab, with its own id the media helper accepts.
  assert.equal(s.made.length, 1);
  assert.match(s.made[0].props.viewer, /^vhost[a-z0-9]+$/);
  assert.equal(s.made[0].props.embedded, "vhost");
});

test("a saved layout wins over the registry, and a bad one falls back to it", () => {
  const saved = tabs.writeStore({}, "vhost", "s1", tabs.splitLayout(tabs.openTab(tabs.openTab(tabs.emptyLayout(), file("x"), { keep: true }).layout, file("y"), { keep: true }).layout, "down")).text;
  const s = setup({ entry: { file: file("a"), tab: "tab1" }, stored: saved });
  s.host.initHost({}, s.cx);
  assert.equal(s.host.layout.split, "down");
  assert.equal(s.made.length, 2);
  const bad = setup({ entry: { file: file("a"), tab: "tab1" }, stored: "{\"vhost\":{\"layout\":{\"v\":1,\"sides\":[]}}}" });
  bad.host.initHost({}, bad.cx);
  assert.equal(tabs.allTabs(bad.host.layout)[0].file.path, "/repo/a");
});

test("asks from Files open previews, keep on a double click, and are taken once", () => {
  const s = setup({ entry: { file: file("a"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  const now = Date.now();
  s.host.setViewer("vhost", { asks: [{ at: now, file: file("b") }, { at: now + 1, file: file("b"), keep: true }, { at: now + 2, file: { path: "relative" } }] });
  s.host.hostSync(s.cx);
  assert.deepEqual(tabs.allTabs(s.host.layout).map((t) => [t.file.path, t.preview]), [["/repo/a", false], ["/repo/b", false]]);
  s.host.hostSync(s.cx);
  assert.equal(tabs.allTabs(s.host.layout).length, 2);
  // The registry hears the files open here, for the next click to find them.
  const entry = s.host.viewerEntry();
  assert.deepEqual(entry.files.map((f) => f.path), ["/repo/a", "/repo/b"]);
  assert.equal(entry.file.path, "/repo/b");
  assert.equal(JSON.stringify(s.calls.run.at(-1)), JSON.stringify(["tab.rename", { id: "tab1", name: "b" }]));
});

test("the registry is written on changes, not on every tick", () => {
  const s = setup({ entry: { file: file("a"), tab: "tab1" } });
  s.host.initHost({}, s.cx);
  s.host.hostSync(s.cx);
  const before = s.calls.setShared;
  for (let i = 0; i < 20; i++) s.host.hostSync(s.cx);
  assert.equal(s.calls.setShared, before);
  s.host.openInTabs(file("c"));
  s.host.hostSync(s.cx);
  assert.ok(s.calls.setShared > before);
});

test("a clean tab closes at once; unsaved edits ask, and a save that left edits asks again", async () => {
  const s = setup({ entry: { file: file("a"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  s.host.openInTabs(file("b"), { keep: true });
  s.host.hostSync(s.cx);
  const clean = attach(s, "a", {});
  s.host.closeTabAsk(tabOf(s.host, "a").id, s.cx);
  assert.equal(tabOf(s.host, "a"), undefined);
  await new Promise((done) => setTimeout(done));
  assert.equal(clean.closes, 1);

  const doc = attach(s, "b", { ed: { dirty: true } });
  const id = tabOf(s.host, "b").id;
  s.host.closeTabAsk(id, s.cx);
  assert.equal(s.host.closing.phase, "ask");
  s.host.answerClose("save", s.cx);
  assert.ok(doc.docQueue.includes("save"));
  // The doc runs the save in its own tick; typing goes on meanwhile.
  doc.docQueue = [];
  doc.edSaving = {};
  s.host.hostSync(s.cx);
  assert.equal(s.host.closing.phase, "saving");
  doc.edSaving = null;
  s.host.hostSync(s.cx);
  assert.equal(s.host.closing.phase, "ask");
  assert.match(s.host.closing.note, /new edits/);
  assert.ok(tabOf(s.host, "b"));
  // Saved for good: the tab closes.
  s.host.answerClose("save", s.cx);
  doc.docQueue = [];
  doc.ed.dirty = false;
  s.host.hostSync(s.cx);
  assert.equal(s.host.closing, null);
  assert.equal(tabOf(s.host, "b"), undefined);
});

test("Discard waits for a save being written, a conflict can't be saved over from the close", () => {
  const s = setup({ entry: { file: file("a"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  const doc = attach(s, "a", { ed: { dirty: true }, edSaving: {} });
  const id = tabOf(s.host, "a").id;
  s.host.closeTabAsk(id, s.cx);
  s.host.answerClose("discard", s.cx);
  assert.equal(s.host.closing.phase, "ask");
  assert.deepEqual(doc.docQueue, []);
  doc.edSaving = null;
  s.host.answerClose("save", s.cx);
  doc.docQueue = [];
  doc.edConflict = { disk: "theirs" };
  s.host.hostSync(s.cx);
  assert.equal(s.host.closing.conflict, true);
  s.host.answerClose("save", s.cx);
  assert.equal(s.host.closing.phase, "ask");
  s.host.answerClose("discard", s.cx);
  assert.deepEqual(doc.docQueue, ["discard"]);
  doc.docQueue = [];
  doc.edDiscarded = true;
  s.host.hostSync(s.cx);
  assert.equal(tabOf(s.host, "a"), undefined);
});

test("a waiting draft, an editor still opening and an unrestored editing tab never close silently", () => {
  const s = setup({ entry: { file: file("a"), preview: false, editing: true, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  s.host.openInTabs(file("b"), { keep: true });
  s.host.setLayout(tabs.updateTab(s.host.layout, tabOf(s.host, "b").id, { view: { editing: true } }));
  s.host.setLayout(tabs.activate(s.host.layout, tabOf(s.host, "a").id));
  // b was editing before the restart and has no doc yet.
  const b = tabOf(s.host, "b").id;
  assert.equal(s.mod.tabRisk(null, tabOf(s.host, "b")), "unrestored");
  s.host.closeTabAsk(b, s.cx);
  assert.ok(tabOf(s.host, "b"));
  assert.match(s.host.notice.text, /loading its unsaved edits/);
  assert.equal(s.host.layout.sides[0].active, b);
  // A preview can't take an unrestored editing tab's place either.
  assert.equal(s.mod.docBusy(null, tabOf(s.host, "b")), true);

  const a = attach(s, "a", { edDraft: { text: "old" }, ed: { dirty: false } });
  s.host.closeTabAsk(tabOf(s.host, "a").id, s.cx);
  assert.equal(s.host.closing.phase, "draft");
  s.host.answerClose("discard", s.cx);
  assert.equal(s.host.closing.phase, "draft");
  s.host.answerClose("keep", s.cx);
  assert.equal(tabOf(s.host, "a"), undefined);
  void a;

  const starting = fakeDoc({ edStarting: {}, viewerEntry: () => ({ editing: true }) });
  assert.equal(s.mod.tabRisk(starting, {}), "starting");
  assert.equal(s.mod.tabRisk(fakeDoc({ edStarting: {}, viewerEntry: () => ({ editing: false }) }), {}), null);
});

test("closing the host starts every doc's close at once and keeps the layout", async () => {
  const s = setup({ entry: { file: file("a"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  s.host.openInTabs(file("b"), { keep: true });
  s.host.splitHere("right", s.cx);
  s.host.hostSync(s.cx);
  let release;
  const gate = new Promise((done) => (release = done));
  const a = attach(s, "a", { ed: { dirty: true }, closing: gate });
  const b = attach(s, "b", { ed: { dirty: true }, closing: gate });
  const done = s.host.closeHost();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(a.closes, 1);
  assert.equal(b.closes, 1);
  release();
  await done;
  const kept = tabs.readStore(s.storage.get(s.mod.STORE)).vhost;
  assert.equal(kept.layout.split, "right");
  assert.doesNotMatch(s.storage.get(s.mod.STORE), /dirty|closing/);
  assert.equal(s.mod.HOSTS.has("vhost"), false);
});

test("a split with one file gives the keyboard to the empty side and keeps it there", () => {
  const s = setup({ entry: { file: file("a"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  let focusedA = true;
  attach(s, "a", { edFocus: { is_focused: () => focusedA } });
  s.host.hostSync(s.cx);
  assert.equal(s.host.layout.focus, 0);
  s.host.splitHere("right", s.cx);
  assert.equal(s.host.layout.focus, 1);
  assert.equal(s.host.tabsFocus.focused, 1);
  // The editor on the left still reports the keyboard for a moment: no pull back.
  s.host.hostSync(s.cx);
  assert.equal(s.host.layout.focus, 1);
  focusedA = false;
  s.host.hostSync(s.cx);
  focusedA = true;
  s.host.hostSync(s.cx);
  assert.equal(s.host.layout.focus, 0);
});

test("past the limit a file is refused with a notice and nothing closes", () => {
  const s = setup({ entry: { file: file("k0"), preview: false, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  for (let i = 1; i < tabs.MAX_TABS; i++) s.host.openInTabs(file(`k${i}`), { keep: true });
  assert.equal(tabs.allTabs(s.host.layout).length, tabs.MAX_TABS);
  assert.equal(s.host.openInTabs(file("over"), { keep: true }), null);
  assert.equal(tabs.allTabs(s.host.layout).length, tabs.MAX_TABS);
  assert.match(s.host.notice.text, /Close one to open over/);
});

test("a doc's own changes land on its tab, its links open beside it", () => {
  const s = setup({ entry: { file: file("a.md"), preview: true, tab: "tab1" } });
  s.host.initHost({}, s.cx);
  s.mod.HOSTS.set("vhost", s.host);
  const tab = tabs.allTabs(s.host.layout)[0];
  const doc = Object.assign(Object.create(s.mod.workbenchMethods), { embedded: "vhost", tabId: tab.id });
  assert.equal(doc.docEntry().preview, true);
  doc.docChanged({ editing: true, preview: false, markdown: "rich", side: true, junk: 1 });
  const after = tabs.allTabs(s.host.layout)[0];
  assert.equal(after.preview, false);
  assert.deepEqual({ ...after.view }, { markdown: "rich", editing: true, side: true });
  doc.docOpen(file("b.md"));
  assert.equal(tabs.allTabs(s.host.layout).length, 2);
  doc.docOpen({ path: "../evil" });
  assert.equal(tabs.allTabs(s.host.layout).length, 2);
});
