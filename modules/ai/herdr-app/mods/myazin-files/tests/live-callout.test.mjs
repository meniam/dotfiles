// The live view's callouts, highlights and tasks drawn on a stand-in for Herdr: elements record
// the calls made on them, so a frame can be built and its boxes read back.
// Run: node --test modules/ai/herdr-app/mods/myazin-files/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./load.mjs";
import { EditorCore } from "../editor/core.js";
import { colAt, layoutLine, placeOf, spanRows } from "../editor/layout.js";
import { Syntax, parserFor } from "../editor/language.js";
import { LIVE_MAX_CHARS, REFERENCE, headingAnchor, imageLine, parentOf } from "../files/model.js";

function element() {
  const calls = [];
  const kids = [];
  const self = new Proxy(
    {},
    {
      get(_t, name) {
        if (name === "calls") return calls;
        if (name === "kids") return kids;
        if (name === "child") return (c) => (c !== null && c !== undefined && kids.push(c), self);
        if (name === "children") return (list) => (kids.push(...[list].flat(Infinity).filter(Boolean)), self);
        if (name === "when") return (cond, fn) => (cond ? fn(self) : self);
        return (...args) => (calls.push([name, ...args]), self);
      },
    },
  );
  return self;
}
const walk = (el, fn) => {
  if (!el || typeof el === "string") return;
  fn(el);
  for (const k of el.kids ?? []) walk(k, fn);
};
const callOf = (el, name) => el.calls.find((c) => c[0] === name);

const theme = () => ({ foreground: "#ffffff", dim: "#888888", border: "#333333", hover: "#222222", background: "#000000", selection: "#444444", surface: "#111111", ansi1: "#ff0000", ansi2: "#00ff00", ansi3: "#ffff00", ansi4: "#0000ff", ansi5: "#ff00ff", ansi6: "#00ffff" });
const { liveMethods } = load("views/live.js", "liveMethods", {
  div: element,
  h_flex: element,
  colAt, layoutLine, placeOf, spanRows,
  Icon: () => element(),
  codeSize: () => 14,
  hairline: () => 0.5,
  LIVE_MAX_CHARS, REFERENCE, headingAnchor, imageLine, parentOf,
  appHome: () => "/tmp",
  exec: async () => ({ code: 0 }),
  settings: () => ({ zoom: 1 }),
  theme,
  isLight: () => false,
  Map, Set, Math, Number, Array, Object, JSON, String, RegExp, console,
});

function viewer(text, { readOnly = true } = {}) {
  const ed = new EditorCore(text, { indent: "  " });
  const syntax = new Syntax(parserFor("markdown"));
  syntax.edit([], ed.doc.input());
  syntax.ensure(ed.doc.length, 5000);
  return Object.assign({}, liveMethods, {
    ed,
    edSyntax: syntax,
    edReadOnly: readOnly,
    edLanguage: "markdown",
    edSize: { width: 800, height: 600 },
    edCharW: 8,
    edScrollTop: 0,
    edPicH: new Map(),
    file: { path: "/tmp/x.md" },
    gutterWidth: () => 0,
    textWidth() {
      return this.edSize.width;
    },
    liveDiagram: () => null,
    livePictures: () => element(),
  });
}

// The frame's rows: for each line, its text and the box elements of its callouts.
function frame(v) {
  const t = theme();
  const out = v.liveRows({
    t, ed: v.ed, runsFor: (a, b) => Array.from({ length: b - a + 1 }, () => []), colors: { link: "#00f" }, focused: true, matches: [], bracket: null,
    hunks: () => null, charW: 8, gutter: 0, selection: "#444444", size: 14,
  });
  const rows = new Map();
  for (const r of out.rows) {
    const m = /^ed-row-(\d+)-(\d+)$/.exec(r.calls.find((c) => c[0] === "id")?.[1] ?? "");
    if (!m) continue;
    const boxes = [];
    walk(r, (el) => {
      const id = callOf(el, "id")?.[1];
      if (id?.startsWith("ed-callout-")) boxes.push(el);
    });
    rows.set(Number(m[1]), { boxes, row: r });
  }
  return rows;
}

const OUTLINE = "> [!warning|outline] Title\n> body\n";

test("a callout's variants are drawn: fill tinted, outline framed, plain in the border colour", () => {
  const rows = frame(viewer(`> [!note] Fill\n> a\n\n${OUTLINE}\n> [!plain]\n> p\n`));
  const fill = rows.get(0).boxes[0];
  assert.match(callOf(fill, "bg")[1], /1f$/);
  assert.ok(callOf(fill, "rounded_t"));
  assert.equal(callOf(rows.get(1).boxes[0], "rounded_b")?.[0], "rounded_b");
  // Outline: sides on every row, the top on the first, the bottom on the last.
  const top = rows.get(3).boxes[0];
  const bottom = rows.get(4).boxes[0];
  assert.ok(callOf(top, "border_l") && callOf(top, "border_r") && callOf(top, "border_t") && !callOf(top, "border_b"));
  assert.ok(callOf(bottom, "border_l") && callOf(bottom, "border_b") && !callOf(bottom, "border_t"));
  assert.equal(callOf(top, "bg"), undefined);
  // `[!plain]`'s empty header takes no room: its frame starts on the body's row.
  assert.equal(rows.has(6), false);
  const plain = rows.get(7).boxes[0];
  assert.equal(callOf(plain, "border_color")[1], "#333333");
  assert.ok(callOf(plain, "border_t") && callOf(plain, "border_b"));
});

test("a nested callout's box is the same on every line and steps in", () => {
  const rows = frame(viewer("> [!note] Outer\n> > [!tip|outline] Inner\n> > text\n>\n> after\n"));
  const left = (box) => callOf(box, "left")[1];
  const inner = [1, 2].map((n) => rows.get(n).boxes[1]);
  assert.equal(left(inner[0]), left(inner[1]));
  assert.ok(left(inner[0]) > left(rows.get(1).boxes[0]));
  // The inner frame sits over the page's colour, or the outer fill would show through.
  assert.equal(callOf(inner[0], "bg")[1], "#000000");
  assert.equal(rows.get(4).boxes.length, 1);
});

test("a callout that folds, also inside a quote, hides its body", () => {
  const v = viewer("> Quote\n>\n> > [!faq]- Question\n> > Answer\n> > more\n\n> > [!faq]- First line\n> > hidden\n\nend\n");
  const lines = v.liveLayout().lines;
  assert.equal(lines[3].hidden, true);
  assert.equal(lines[4].hidden, true);
  assert.notEqual(lines[2].hidden, true);
  assert.equal(lines[2].folded, true);
  // At the start of its quote too.
  assert.equal(lines[7].hidden, true);
  assert.equal(lines[6].folded, true);
  assert.notEqual(lines[9].hidden, true);
  // Opened by a click, it shows its body.
  v.toggleFold(2, { notify() {} });
  assert.notEqual(v.liveLayout().lines[3].hidden, true);
  assert.equal(v.liveLayout().lines[7].hidden, true);
});

test("a header with a fold sign and nothing else stays to open", () => {
  const lines = viewer("> [!plain]-\n> body\n\nend\n").liveLayout().lines;
  assert.notEqual(lines[0].hidden, true);
  assert.equal(lines[1].hidden, true);
});

test("==highlights== get a background and comments no room", () => {
  const v = viewer("a ==🔴hot== b %%x%% %%y%%\n\n%%x%% %%y%%\n![[cat.png]]\n%%\n![[dog.png]]\n%%\n");
  const lines = v.liveLayout().lines;
  const rows = frame(v);
  const hl = [];
  walk(rows.get(0).row, (el) => {
    const bg = callOf(el, "bg");
    if (bg && /44$/.test(bg[1])) hl.push(bg[1]);
  });
  assert.deepEqual(hl, ["#ff000044"]);
  assert.equal(lines[2].hidden, true);
  // A picture's embed inside a block comment isn't shown.
  assert.ok(lines[5].hidden || !lines[5].pics);
});

test("a task with another status draws its sign", () => {
  const rows = frame(viewer("- [/] doing\n- [x] done\n"));
  let ids = [];
  walk(rows.get(0).row, (el) => ids.push(callOf(el, "id")?.[1]));
  assert.ok(ids.includes("ed-task-0"));
  // A click on a status other than `[ ]` and `[x]` toggles nothing; on `[x]` it does.
  const v = viewer("- [/] doing\n- [x] done\n");
  const at = (line) => ({ x: v.liveLeft() + 4, y: 16 + line * 22 + 5 });
  assert.equal(v.liveTaskAt(at(0)), null);
  assert.equal(v.liveTaskAt(at(1))?.done, true);
});
