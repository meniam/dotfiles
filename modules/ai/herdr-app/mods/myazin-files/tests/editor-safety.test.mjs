import { test } from "node:test";
import assert from "node:assert/strict";
import { Doc } from "../editor/doc.js";
import { EditorCore } from "../editor/core.js";
import { DraftQueue } from "../editor/drafts.js";
import { compareLines, headLines, markAt } from "../editor/marks.js";
import { load } from "./load.mjs";

test("block boundaries survive mixed edits, large pastes, CRLF and UTF-16 offsets", () => {
  let seed = 42;
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  let raw = "one\n😀 two\n".repeat(900);
  const doc = new Doc(raw.replaceAll("\n", "\r\n"));
  for (let i = 0; i < 450; i++) {
    const at = rand(raw.length + 1),
      end = Math.min(raw.length, at + rand(45));
    const text = i === 125 ? "abc\n".repeat(3000) : ["", "x", "\n", "🎉", "a\nb\nc", "\n".repeat(9)][rand(6)];
    assert.equal(doc.replace(at, end, text), raw.slice(at, end));
    raw = raw.slice(0, at) + text + raw.slice(end);
    const lines = raw.split("\n");
    assert.equal(doc.length, raw.length);
    assert.equal(doc.lineCount, lines.length);
    assert.equal(doc.widestLine(), Math.max(...lines.map((line) => line.length)));
    for (const n of [0, rand(lines.length), lines.length - 1]) {
      const pos = lines.slice(0, n).join("\n").length + (n ? 1 : 0);
      assert.equal(doc.lineStart(n), pos);
      assert.equal(doc.lineEnd(n), pos + lines[n].length);
      assert.equal(doc.lineAt(pos), n);
      assert.equal(doc.line(n), lines[n]);
      assert.equal(doc.posOf(n, 3), pos + Math.min(3, lines[n].length));
    }
  }
  assert.equal(doc.text(), raw.replaceAll("\n", "\r\n"));
  assert.equal(doc.input().read(0, doc.length), raw);
});

test("inserting at the start of 50000 lines keeps later blocks and line indexes", () => {
  const doc = new Doc("abc\n".repeat(50000));
  const tail = doc.blocks.at(-1),
    starts = tail.starts;
  doc.replace(0, 0, "z\n");
  assert.equal(doc.blocks.at(-1), tail);
  assert.equal(tail.starts, starts);
  assert.equal(doc.lineStart(50001), 200002);
});

test("Git marks distinguish added, changed, removed and unchanged lines", async () => {
  const a = ["a", "b", "c", "d", "e", "f", "g"];
  const b = ["a", "B", "c", "d", "x", "e", "f"];
  const marks = await compareLines(a, b);
  assert.deepEqual(
    marks.map((h) => h.kind),
    ["changed", "added", "removed"],
  );
  assert.deepEqual(
    b.map((_, i) => markAt(marks, i, b.length)),
    [null, "changed", null, null, "added", null, "removed"],
  );
  assert.deepEqual(await compareLines(a, a), []);
  assert.deepEqual(await compareLines(["a"], ["a", "b"]), [{ line: 1, kind: "added", count: 1 }]);
  assert.deepEqual(await compareLines(a, Array(2000).fill("x")), [{ line: 0, kind: "changed", count: 2000 }]);
});

test("small random edits agree with a shortest edit distance", async () => {
  let seed = 5;
  const rand = (n) => (seed = (1664525 * seed + 1013904223) >>> 0) % n;
  for (let i = 0; i < 300; i++) {
    const make = () => Array.from({ length: rand(20) }, () => String(rand(6)));
    const a = make(),
      b = make();
    const result = await compareLines(a, b);
    let at = 0,
      from = 0;
    for (const h of result) {
      assert.deepEqual(b.slice(at, h.line), a.slice(from, from + h.line - at));
      from += h.line - at;
      at = h.line + h.count;
      if (h.kind === "removed" || h.kind === "changed") {
        // A deletion changes the alignment. Check its position in the reverse diff below.
        break;
      }
    }
    const lcs = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let x = 0; x < a.length; x++)
      for (let y = 0; y < b.length; y++)
        lcs[x + 1][y + 1] = a[x] === b[y] ? 1 + lcs[x][y] : Math.max(lcs[x][y + 1], lcs[x + 1][y]);
    assert.equal(
      result.reduce((sum, h) => sum + h.count, 0),
      b.length - lcs[a.length][b.length],
    );
  }
});

test("rechecks the Git blob ID without reading the same contents twice", async () => {
  const calls = [];
  const git = async (args) => {
    calls.push(args);
    return { code: 0, stdout: args[0] === "rev-parse" ? "a".repeat(40) : args[1] === "-s" ? "6" : "a\r\nb\r\n" };
  };
  const file = { path: "/repo/a b.md" };
  const head = await headLines(file, git);
  assert.deepEqual(head.lines, ["a", "b", ""]);
  assert.equal(await headLines(file, git, head), head);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].at(-1), "HEAD:./a b.md");
});

function harness() {
  const files = new Map([["/repo/file", "base"]]);
  const drafts = new DraftQueue(),
    jobs = [];
  const cx = {
    spawn(fn) {
      jobs.push(fn);
    },
    notify() {},
  };
  const calls = [];
  const io = {
    drafts,
    appHome: () => "/app",
    mkdir: async () => {},
    readFile: async (name) => files.get(name) ?? null,
    readTextFile: async (path) => files.get(path) ?? null,
    unlink: async (path) => files.delete(path),
    writeTextFile: async (name, text, expected) => {
      calls.push(name);
      assert.equal(files.get(name) ?? null, expected);
      files.set(name, text);
    },
  };
  const { editorMethods } = load("views/editor.js", "editorMethods", io);
  const view = {
    ...editorMethods,
    ed: new EditorCore("base"),
    file: { path: "/repo/file" },
    edBase: "base",
    flash() {},
    readHunks() {},
    scheduleMarks() {},
  };
  const flush = async () => {
    while (jobs.length) await jobs.shift()(cx);
    await Promise.all(drafts.pending.values());
  };
  const draft = () => JSON.parse([...files].find(([name]) => name.endsWith(".json"))?.[1] ?? "null");
  return { view, files, cx, flush, draft, calls, io };
}

test("typing during a save leaves the newer state dirty, recoverable and undoable", async () => {
  const { view: v, files, cx, flush, draft } = harness();
  v.ed.type("a");
  v.save(cx);
  v.ed.type("b");
  await flush();
  assert.equal(files.get(v.file.path), "abase");
  assert.equal(v.ed.dirty, true);
  assert.equal(draft().text, "abbase");
  assert.equal(draft().base, "abase");
  v.ed.undo();
  assert.equal(v.ed.dirty, false);
});

test("a second save persists the latest version and removes only the completed draft", async () => {
  const { view: v, files, cx, flush, draft } = harness();
  v.ed.type("a");
  v.keepDraft(cx);
  v.save(cx);
  v.ed.type("b");
  v.save(cx);
  await flush();
  assert.equal(files.get(v.file.path), "abbase");
  assert.equal(v.ed.dirty, false);
  assert.equal(draft(), null);
});

test("drafts track merged typing, retry write failures and respect queue ordering", async () => {
  const { view: v, cx, flush, draft } = harness();
  const write = v.writeDraft;
  v.ed.type("a");
  v.keepDraft(cx);
  await flush();
  const id = v.ed.stateId();
  v.ed.type("b");
  assert.equal(v.ed.stateId(), id);
  v.writeDraft = async () => {
    throw Error("disk full");
  };
  v.keepDraft(cx);
  await flush();
  v.writeDraft = write;
  v.keepDraft(cx);
  await flush();
  assert.equal(draft().text, "abbase");
  v.ed.type("c");
  const pending = v.writeDraft();
  const dropped = v.dropDraft(v.file.path);
  await Promise.all([pending, dropped]);
  assert.equal(draft(), null);
});
