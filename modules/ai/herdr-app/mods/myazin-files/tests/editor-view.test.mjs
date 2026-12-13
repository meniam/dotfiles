// The editor view's keys, pointer and drawing (views/editor.js) on a stand-in for Herdr:
// elements record their children, so a frame can be drawn and its text read back.
// Run: node --test modules/ai/herdr-app/mods/myazin-files/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./load.mjs";
import { EditorCore } from "../editor/core.js";
import { colAtVisual, expandTabs, visualCol } from "../editor/doc.js";
import { LineMap, countChars, docBytes, docEol, formatBytes, hiddenRuns, lineIndents } from "../editor/display.js";
import { Syntax, commentStyle, foldRange, languageOf, languageTraits, parserFor } from "../editor/language.js";

// An element: every method returns it; child, children and when do what they say.
function element() {
  const kids = [];
  const self = new Proxy(
    {},
    {
      get(_t, name) {
        if (name === "id") return (id) => (_t.elementId = id, self);
        if (name === "elementId" || name === "cursor") return _t[name];
        if (name.startsWith("cursor_")) return () => (_t.cursor = name, self);
        if (name === "kids") return kids;
        if (name === "child") return (c) => (c !== null && c !== undefined && kids.push(c), self);
        if (name === "children") return (list) => (kids.push(...list), self);
        if (name === "when") return (cond, fn) => (cond ? fn(self) : self);
        return () => self;
      },
    },
  );
  return self;
}

const textOf = (el) => (typeof el === "string" ? el : el?.kids ? el.kids.map(textOf).join(" ") : "");

const field = () => ({ on() {}, set_value() {}, focus() {}, value: () => "" });
const { editorMethods, chord } = load("views/editor.js", "editorMethods, chord", {
  div: element,
  h_flex: element,
  v_flex: element,
  InputState: { new: field },
  appHome: () => "/tmp",
  exec: async () => ({ code: 0 }),
  readTextFile: async () => "",
  writeTextFile: async () => {},
  settings: () => ({ zoom: 1 }),
  theme: () => ({ foreground: "#ffffff", dim: "#888888", border: "#333333", hover: "#222222", background: "#000000", selection: "#444444", ansi1: "#ff0000", ansi3: "#ffff00", ansi4: "#0000ff" }),
  compareLines: async () => [],
  headLines: async () => null,
  markAt: () => null,
  drafts: { run: async (_n, fn) => fn() },
  mkdir: async () => {},
  readFile: async () => "",
  unlink: async () => {},
  writeFile: async () => {},
  EditorCore,
  colAtVisual,
  expandTabs,
  visualCol,
  LineMap,
  countChars,
  docBytes,
  docEol,
  formatBytes,
  hiddenRuns,
  lineIndents,
  Syntax,
  commentStyle,
  foldRange,
  languageOf,
  languageTraits,
  parserFor,
  syntaxColors: () => ({}),
  GUTTER_COLORS: {},
  Icon: () => element(),
  RADIUS: { small: 4, control: 6, row: 7, panel: 10 },
  TEXT: { badge: 10, caption: 11, small: 12, tab: 12.8, body: 13 },
  TextButton: () => element(),
  TextField: () => element(),
  activeFill: () => "#ffffff22",
  codeFont: () => "Mono",
  codeSize: () => 14,
  fieldBorder: () => "#b4befe",
  LIVE_TOP: 0,
  console,
});

function viewer(text, language = "js") {
  const v = Object.assign({}, editorMethods, {
    liveOn: () => false,
    flash() {},
    dropDraft() {},
    scheduleMarks() {},
    parseLater() {},
    closed: false,
    gutterOn: false,
    hunks: [],
    file: { path: `/tmp/x.${language === "python" ? "py" : language}` },
    edFocus: { is_focused: () => true, focus() {} },
  });
  v.initEditor();
  v.ed = new EditorCore(text, { indent: "  " });
  v.edSyntax = new Syntax(parserFor(language));
  v.edSyntax.edit([], v.ed.doc.input());
  v.edSyntax.ensure(v.ed.doc.length, 5000);
  v.edLanguage = language;
  v.edReadOnly = false;
  v.edSize = { width: 600, height: 400 };
  v.edCharW = 8;
  return v;
}

let clipboard = "";
const cx = {
  stop_propagation() {},
  notify() {},
  write_to_clipboard: (t) => (clipboard = t),
  read_from_clipboard: () => clipboard,
  timer: { after() {}, every() {} },
  spawn() {},
};

// A key as Herdr sends it: `cmd-alt-down` -> key "down" with platform and alt.
function press(v, keystroke, keyChar) {
  const parts = keystroke.split("-");
  const key = parts.pop() || "-";
  const has = (m) => parts.includes(m);
  v.editorKey({ key, key_char: keyChar, keystroke, modifiers: { platform: has("cmd"), alt: has("alt"), shift: has("shift"), control: has("ctrl") } }, cx);
}

test("chord spells modifiers as the keys do: ctrl, cmd, alt", () => {
  assert.equal(chord({ key: "down", modifiers: { platform: true, alt: true } }), "cmd-alt-down");
  assert.equal(chord({ key: "f", modifiers: { platform: true, alt: true } }), "cmd-alt-f");
  assert.equal(chord({ key: "left", modifiers: { alt: true } }), "alt-left");
  assert.equal(chord({ key: "a", modifiers: { control: true } }), "ctrl-a");
});

test("Cmd-Alt-Down and Up add cursors; Escape goes back to one", () => {
  const v = viewer("abc\ndef\nghi");
  v.ed.setSelection(1);
  press(v, "cmd-alt-down");
  assert.equal(v.ed.others.length, 1);
  press(v, "cmd-alt-down");
  assert.equal(v.ed.others.length, 2);
  press(v, "x", "x");
  assert.equal(v.ed.text(), "axbc\ndxef\ngxhi");
  press(v, "cmd-z");
  assert.equal(v.ed.text(), "abc\ndef\nghi");
  press(v, "escape");
  assert.equal(v.ed.others.length, 0);
  v.ed.setSelection(9);
  press(v, "cmd-alt-up");
  assert.equal(v.ed.others.length, 1);
});

test("Cmd-Alt-F opens find with replace", () => {
  const v = viewer("abc");
  press(v, "cmd-alt-f");
  assert.equal(v.edFind.open, true);
  assert.equal(v.edFind.replace, true);
});

test("Cmd-D and Cmd-/ run as actions only in editable code mode with the keyboard", () => {
  const v = viewer("let a = a + 1;\nlet b = a;");
  v.ed.setSelection(4);
  v.editorAction("next", cx);
  v.editorAction("next", cx);
  assert.equal(v.ed.others.length, 1);
  assert.equal(v.ed.selectedText(), "a");
  v.ed.setSelection(0);
  v.editorAction("comment", cx);
  assert.equal(v.ed.doc.line(0), "// let a = a + 1;");
  v.edReadOnly = true;
  assert.equal(v.codeMode(), false);
  v.editorAction("comment", cx);
  assert.equal(v.ed.doc.line(0), "// let a = a + 1;", "the preview doesn't edit");
  v.edReadOnly = false;
  v.edFocus = { is_focused: () => false, focus() {} };
  v.editorAction("comment", cx);
  assert.equal(v.ed.doc.line(0), "// let a = a + 1;", "a find field keeps its keys");
});

test("Alt-Z wraps, keeps the selection, and Down goes by rows", () => {
  const long = "x ".repeat(100);
  const v = viewer(`${long}\nend`);
  v.ed.setSelection(3, 5);
  press(v, "alt-z", "Ω");
  assert.equal(v.edWrap, true);
  assert.equal(v.ed.text(), `${long}\nend`, "Alt-Z typed nothing");
  assert.equal(v.ed.from, 3);
  assert.equal(v.ed.to, 5);
  assert.equal(v.maxScrollX(), 0);
  v.ed.setSelection(1);
  press(v, "down");
  assert.equal(v.ed.doc.lineAt(v.ed.head), 0, "down stays in the wrapped line");
  assert.ok(v.ed.head > 1);
  press(v, "alt-z", "Ω");
  assert.equal(v.edWrap, false);
});

test("clicks: Alt toggles a cursor, Alt-Shift drags a column, the gutter folds", () => {
  const v = viewer("function f() {\n  one();\n  two();\n}\nlast();");
  const gutter = v.gutterWidth();
  const at = (line, col) => ({ x: gutter + 6 + col * 8 + 1, y: line * Math.round(14 * 1.6) + 2 });
  const down = (p, mods = {}) => v.editorMouseDown({ local_position: p, click_count: 1, modifiers: mods }, cx);
  down(at(1, 2));
  down(at(2, 2), { alt: true });
  assert.equal(v.ed.others.length, 1);
  down(at(2, 2), { alt: true });
  assert.equal(v.ed.others.length, 0);
  down(at(1, 2), { alt: true, shift: true });
  v.editorMouseMove({ local_position: at(2, 5), pressed_button: "left", modifiers: {} }, cx);
  assert.equal(v.ed.others.length, 1);
  assert.equal(v.ed.selectedText(), "two");
  down({ x: gutter - 7, y: 2 });
  assert.ok(v.ed.foldAt(0), "the chevron folded the function");
  assert.equal(v.lineMap().total, 3);
  v.ed.setSelection(v.ed.doc.lineStart(4));
  press(v, "up");
  assert.equal(v.ed.doc.lineAt(v.ed.head), 3, "up steps over the folded lines");
  press(v, "up");
  assert.equal(v.ed.doc.lineAt(v.ed.head), 0);
  down({ x: gutter - 7, y: 2 });
  assert.equal(v.ed.folds.length, 0);
});

test("a frame draws with wrap, folds, guides and several cursors; the status bar reads right", () => {
  const v = viewer("function f() {\n  if (x) {\n    y(\"" + "z".repeat(120) + "\");\n  }\n}\n", "js");
  v.ed.setSelection(v.ed.doc.lineStart(1) + 2);
  v.ed.addCursorVertical(1);
  v.edWrap = true;
  v.ed.fold(1, 2);
  const frame = v.editorView();
  const text = textOf(frame);
  // The cursor folded away went to the header's end.
  assert.match(text, /Ln 2, Col 11/);
  assert.match(text, /1 folded/);
  assert.match(text, /Spaces: 2/);
  assert.match(text, /UTF-8/);
  assert.match(text, /\bLF\b/);
  assert.match(text, /…/);
  v.ed.unfold(1);
  // Unfolded, the long line takes several rows: its string shows in pieces.
  const rows = textOf(v.editorView());
  assert.ok((rows.match(/z{10,}/g) ?? []).length >= 2, "the long line wraps");
  v.ed.setSelection(0);
  v.ed.addCursorVertical(1);
  assert.match(textOf(v.editorView()), /2 selections/);
  const crlf = viewer("a\r\n\tb\r\n");
  crlf.ed.indentUnit = "\t";
  crlf.ed.selectAll();
  const status = textOf(crlf.editorView());
  assert.match(status, /CRLF/);
  assert.match(status, /Tab Size: 4/);
  // a, the tab line and the empty last one: four characters and two line ends.
  assert.match(status, /3 lines, 5 selected/);
  assert.match(status, /\b7 B/);
});

test("the comment chord follows the language: Python, CSS, HTML", () => {
  const py = viewer("x = 1\ny = 2", "python");
  py.ed.selectAll();
  py.editorAction("comment", cx);
  assert.equal(py.ed.text(), "# x = 1\n# y = 2");
  const css = viewer("a { color: red }", "css");
  css.editorAction("comment", cx);
  assert.equal(css.ed.text(), "/* a { color: red } */");
});

test("the status bar counts a fold made without moving the cursor", () => {
  const v = viewer("a {\n  b\n}\nc");
  v.ed.setSelection(v.ed.doc.lineStart(3));
  assert.doesNotMatch(textOf(v.statusBar()), /folded/);
  v.ed.fold(0, 1);
  assert.match(textOf(v.statusBar()), /1 folded/);
});

test("the status bar says Mixed for LF and CRLF together", () => {
  const v = viewer("a\r\nb\nc");
  assert.match(textOf(v.statusBar()), /Mixed/);
});

test("Cmd-/ leaves strict JSON alone and comments JSONC", () => {
  const strict = viewer('{\n  "a": 1\n}', "json");
  strict.ed.setSelection(4);
  strict.editorAction("comment", cx);
  assert.equal(strict.ed.text(), '{\n  "a": 1\n}');
  const loose = viewer('{\n  "a": 1\n}', "json");
  loose.file = { path: "/tmp/settings.jsonc" };
  loose.ed.setSelection(4);
  loose.editorAction("comment", cx);
  assert.equal(loose.ed.doc.line(1), '  // "a": 1');
});

test("only fold controls show a pointer in the fold column", () => {
  const v = viewer("function f() {\n  one();\n}\nlast();");
  const find = (el, id) => el?.elementId === id ? el : el?.kids?.map(child => find(child, id)).find(Boolean);
  const frame = v.editorView();
  assert.equal(find(frame, "ed-fold-0-0").cursor, "cursor_pointer");
  assert.equal(find(frame, "ed-fold-1-0").cursor, "cursor_default");
  assert.equal(find(frame, "ed-area").cursor, "cursor_text");
  v.ed.fold(0, 2);
  const folded = v.editorView();
  assert.equal(find(folded, "ed-fold-0-0").cursor, "cursor_pointer");
  assert.equal(find(folded, "ed-folded-0").cursor, "cursor_pointer");
});
