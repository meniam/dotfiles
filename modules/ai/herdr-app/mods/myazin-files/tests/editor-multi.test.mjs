// The editor's second stage without Herdr: several selections, column selection, Cmd-D,
// comments, folds, soft wrap, indent guides and the status bar's numbers.
// Run: node --test modules/ai/herdr-app/mods/myazin-files/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorCore } from "../editor/core.js";
import { Doc, colAtVisual, visualCol } from "../editor/doc.js";
import { LineMap, docBytes, docEol, countChars, formatBytes, hiddenRuns, lineIndents, wrapLine } from "../editor/display.js";
import { Syntax, commentStyle, foldRange, languageOf, parserFor } from "../editor/language.js";

const core = (text, options = {}) => new EditorCore(text, { indent: "  ", ...options });
const heads = (ed) => ed.sortedRanges().map((r) => [r.anchor, r.head]);
const lonely = (text) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

function parsed(text, language) {
  const ed = core(text);
  const syntax = new Syntax(parserFor(language));
  syntax.edit([], ed.doc.input());
  syntax.ensure(ed.doc.length, 5000);
  return { ed, syntax };
}

test("typing, deleting and undo act on every cursor as one step", () => {
  const ed = core("one\ntwo\nthree");
  ed.setSelection(3);
  ed.toggleCursor(7);
  ed.toggleCursor(13);
  for (const ch of "!?") ed.type(ch);
  assert.equal(ed.text(), "one!?\ntwo!?\nthree!?");
  ed.backspace();
  assert.equal(ed.text(), "one!\ntwo!\nthree!");
  ed.undo();
  assert.equal(ed.text(), "one!?\ntwo!?\nthree!?");
  ed.undo();
  assert.equal(ed.text(), "one\ntwo\nthree");
  assert.deepEqual(heads(ed), [[3, 3], [7, 7], [13, 13]]);
  ed.redo();
  assert.equal(ed.text(), "one!?\ntwo!?\nthree!?");
  assert.equal(ed.others.length, 2);
});

test("Alt-click toggles a cursor and Escape keeps the main one", () => {
  const ed = core("abc\ndef");
  ed.setSelection(1);
  ed.toggleCursor(5);
  assert.equal(ed.others.length, 1);
  assert.equal(ed.head, 5);
  ed.toggleCursor(5);
  assert.equal(ed.others.length, 0);
  assert.equal(ed.head, 1);
  ed.toggleCursor(1);
  assert.equal(ed.head, 1, "the last cursor stays");
  ed.toggleCursor(6);
  ed.singleSelection();
  assert.deepEqual(heads(ed), [[6, 6]]);
});

test("cursors next to each other merge as they delete", () => {
  const ed = core("abcd");
  ed.setSelection(2);
  ed.toggleCursor(3);
  ed.backspace();
  assert.equal(ed.text(), "ad");
  ed.backspace();
  assert.equal(ed.text(), "d");
  assert.equal(ed.others.length, 0);
});

test("Enter, Tab and auto-closed brackets at several cursors", () => {
  const ed = core("a;\nb;");
  ed.setSelection(1);
  ed.toggleCursor(4);
  ed.type("(");
  assert.equal(ed.text(), "a();\nb();");
  ed.newline();
  assert.equal(ed.text(), "a(\n  \n);\nb(\n  \n);");
  ed.indent();
  assert.equal(ed.text(), "a(\n    \n);\nb(\n    \n);");
  ed.undo();
  ed.undo();
  ed.undo();
  assert.equal(ed.text(), "a;\nb;");
});

test("Cmd-Alt-Down adds cursors at the same screen column, past tabs", () => {
  const ed = core("\tx = 1\n    y = 2\nz", { tabSize: 4 });
  ed.setSelection(1);
  assert.ok(ed.addCursorVertical(1));
  assert.deepEqual(heads(ed), [[1, 1], [11, 11]]);
  ed.addCursorVertical(1);
  assert.equal(ed.others.length, 2);
  assert.equal(ed.head, ed.doc.length, "a short line takes its end");
  assert.equal(ed.addCursorVertical(1), false);
});

test("adding a cursor above or below an emoji never splits it", () => {
  const ed = new EditorCore("ab\n😀b");
  ed.setSelection(1);
  ed.addCursorVertical(1);
  ed.type("Z");
  assert.equal(lonely(ed.text()), false, ed.text());
  const up = new EditorCore("😀b\nab");
  up.setSelection(4);
  up.addCursorVertical(-1);
  up.type("Z");
  assert.equal(lonely(up.text()), false, up.text());
  // Plain Up and Down too.
  const move = new EditorCore("ab\n😀b");
  move.setSelection(1);
  move.move("down");
  move.type("Z");
  assert.equal(lonely(move.text()), false);
  assert.equal(colAtVisual("😀b", 1, 4) % 2, 0);
});

test("a column selection never splits an emoji", () => {
  const ed = new EditorCore("abcd\n😀😀\nxy");
  ed.setColumnSelection(0, 1, 2, 3);
  ed.type("-");
  assert.equal(lonely(ed.text()), false, ed.text());
});

test("Alt-Shift-drag selects a column, short lines get a cursor at their end", () => {
  const ed = core("abcdef\nab\n\tcdef", { tabSize: 4 });
  ed.setColumnSelection(0, 1, 2, 5);
  const texts = ed.sortedRanges().map((r) => ed.doc.slice(r.from, r.to));
  // Screen column 1 falls inside the tab: the tab is taken whole.
  assert.deepEqual(texts, ["bcde", "b", "\tc"]);
  ed.type("X");
  assert.equal(ed.text(), "aXf\naX\nXdef");
  ed.undo();
  assert.equal(ed.text(), "abcdef\nab\n\tcdef");
});

test("a column of many cursors edits in linear time", () => {
  const lines = 20000;
  const ed = core(Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n"));
  ed.setColumnSelection(0, 0, lines - 1, 0);
  const start = Date.now();
  ed.type("#");
  ed.backspace();
  ed.paste("x");
  const took = Date.now() - start;
  assert.equal(ed.doc.line(lines - 1), `xline ${lines - 1}`);
  assert.equal(ed.others.length, lines - 1);
  assert.ok(took < 3000, `took ${took} ms`);
});

test("paste spreads one line per cursor, else the whole text at each", () => {
  const ed = core("a\nb\nc");
  ed.setColumnSelection(0, 1, 2, 1);
  ed.paste("1\n2\n3\n");
  assert.equal(ed.text(), "a1\nb2\nc3");
  ed.paste("--");
  assert.equal(ed.text(), "a1--\nb2--\nc3--");
});

test("copy and cut over several selections", () => {
  const ed = core("foo bar\nfoo baz");
  ed.setSelection(0, 3);
  ed.addNextOccurrence();
  assert.equal(ed.copyText(), "foo\nfoo");
  assert.equal(ed.cut(), "foo\nfoo");
  assert.equal(ed.text(), " bar\n baz");
  ed.undo();
  assert.equal(ed.text(), "foo bar\nfoo baz");
  const lines = core("one\ntwo\nthree");
  lines.setSelection(1);
  lines.toggleCursor(2);
  lines.toggleCursor(9);
  assert.equal(lines.cut(), "one\nthree\n");
  assert.equal(lines.text(), "two");
});

test("Cmd-D picks the word, then each next whole-word match, wrapping round", () => {
  const ed = core("foo food foo\nfoo");
  ed.setSelection(1);
  ed.addNextOccurrence();
  assert.deepEqual(heads(ed), [[0, 3]]);
  ed.addNextOccurrence();
  assert.deepEqual(heads(ed), [[0, 3], [9, 12]]);
  ed.addNextOccurrence();
  ed.addNextOccurrence();
  assert.equal(ed.others.length, 2, "no fourth match: food isn't the word");
  ed.type("x");
  assert.equal(ed.text(), "x food x\nx");
});

test("Cmd-D from a selection finds plain text, case-insensitively by default", () => {
  const ed = core("ab Ab aB");
  ed.setSelection(0, 2);
  ed.addNextOccurrence();
  ed.addNextOccurrence();
  assert.equal(ed.others.length, 2);
  const exact = core("ab Ab ab");
  exact.setSelection(0, 2);
  exact.addNextOccurrence({ caseSensitive: true });
  assert.deepEqual(heads(exact), [[0, 2], [6, 8]]);
});

test("line comments toggle at the smallest indent and keep cursors", () => {
  const ed = core("function f() {\n  a();\n\n    b();\n}");
  ed.setSelection(ed.doc.lineStart(1) + 2, ed.doc.lineStart(3) + 5);
  ed.toggleComment(() => ({ line: "//" }));
  assert.equal(ed.text(), "function f() {\n  // a();\n\n  //   b();\n}");
  ed.toggleComment(() => ({ line: "//" }));
  assert.equal(ed.text(), "function f() {\n  a();\n\n    b();\n}");
  const hash = core("x: 1");
  hash.setSelection(2);
  hash.toggleComment(() => ({ line: "#" }));
  assert.equal(hash.text(), "# x: 1");
  assert.equal(hash.head, 4);
  hash.undo();
  assert.equal(hash.text(), "x: 1");
});

test("block comments wrap the lines and come off again", () => {
  const ed = core("  a { color: red }");
  ed.setSelection(5);
  ed.toggleComment(() => ({ block: ["/*", "*/"] }));
  assert.equal(ed.text(), "  /* a { color: red } */");
  ed.toggleComment(() => ({ block: ["/*", "*/"] }));
  assert.equal(ed.text(), "  a { color: red }");
  const html = core("<p>\n  hi\n</p>");
  html.selectAll();
  html.toggleComment(() => ({ block: ["<!--", "-->"] }));
  assert.equal(html.text(), "<!-- <p>\n  hi\n</p> -->");
});

test("the comment style follows the language at the line, mixed files too", () => {
  const { ed, syntax } = parsed('<div>\n<script>\nlet a = 1;\n</script>\n<style>\np { color: red }\n</style>\n</div>', "html");
  assert.deepEqual(commentStyle(syntax, ed.doc, 0, "html"), { block: ["<!--", "-->"] });
  assert.deepEqual(commentStyle(syntax, ed.doc, 2, "html"), { line: "//" });
  assert.deepEqual(commentStyle(syntax, ed.doc, 5, "html"), { block: ["/*", "*/"] });
  assert.deepEqual(commentStyle(null, ed.doc, 0, "python"), { line: "#" });
  assert.deepEqual(commentStyle(null, ed.doc, 0, null, "x.sh"), { line: "#" });
  assert.equal(commentStyle(null, ed.doc, 0, null, "x.unknown"), null);
});

test("Lezer finds foldable blocks: braces keep their closing line", () => {
  const { ed, syntax } = parsed("function f() {\n  if (x) {\n    y();\n  }\n}\nconst o = [\n  1,\n  2,\n];", "js");
  assert.deepEqual(foldRange(syntax, ed.doc, 0), { header: 0, last: 3 });
  assert.deepEqual(foldRange(syntax, ed.doc, 1), { header: 1, last: 2 });
  assert.equal(foldRange(syntax, ed.doc, 2), null);
  assert.deepEqual(foldRange(syntax, ed.doc, 5), { header: 5, last: 7 });
  const py = parsed("def f():\n    a = 1\n    return a\nb = 2", "python");
  assert.deepEqual(foldRange(py.syntax, py.ed.doc, 0), { header: 0, last: 2 });
  const plain = core("a:\n  b\n  c\nd");
  assert.deepEqual(foldRange(null, plain.doc, 0, 4), { header: 0, last: 2 });
});

test("folds hide lines, follow edits, and open when a cursor goes inside", () => {
  const ed = core("a {\n  b\n  c\n}\nd");
  ed.setSelection(ed.doc.lineStart(2) + 1);
  ed.fold(0, 2);
  assert.equal(ed.head, 3, "a cursor folded away goes to the header's end");
  assert.ok(ed.isHidden(1) && ed.isHidden(2) && !ed.isHidden(3));
  ed.move("down");
  assert.equal(ed.doc.lineAt(ed.head), 3, "Down steps over the folded lines");
  ed.setSelection(0);
  ed.type("x");
  assert.ok(ed.foldAt(0), "an edit before the fold moves it");
  ed.setSelection(ed.doc.lineStart(4));
  ed.newline();
  assert.ok(ed.foldAt(0));
  ed.setSelection(ed.doc.lineStart(1) + 1);
  assert.ok(ed.revealFolds());
  assert.equal(ed.folds.length, 0);
  ed.fold(0, 2);
  ed.change(ed.doc.lineStart(2), ed.doc.lineStart(2), "q");
  assert.equal(ed.folds.length, 0, "an edit inside opens it");
});

test("soft wrap breaks after blanks with a hanging indent", () => {
  const { starts, hang } = wrapLine("    alpha beta gamma delta", 14, 4);
  assert.equal(hang, 4);
  assert.deepEqual(starts, [0, 10, 15, 21]);
  assert.deepEqual(wrapLine("short", 14, 4).starts, [0]);
  // No blank to break at: at the width, but never inside a surrogate pair.
  const emoji = wrapLine("😀😀😀😀😀", 3, 4);
  for (const s of emoji.starts) assert.ok(!/[\udc00-\udfff]/.test("😀😀😀😀😀"[s] ?? ""), `row starts at ${s}`);
  // A tab past the edge after a break at a blank breaks the row again.
  const wide = "a  xxxxx\t";
  const cut = wrapLine(wide, 8, 4);
  const ends = [...cut.starts.slice(1), wide.length];
  cut.starts.forEach((s, k) => {
    const width = visualCol(wide, ends[k], 4) - visualCol(wide, s, 4) + (k ? cut.hang : 0);
    assert.ok(width <= 8, `row ${k} is ${width} wide`);
  });
  const tabs = wrapLine("\t\tx y z w v", 12, 4);
  assert.equal(tabs.hang, 0, "an indent over half the width doesn't hang");
});

test("the line map turns rows into lines through wraps and folds", () => {
  const doc = new Doc("aaaa bbbb cccc\nx\n  dddd eeee ffff\ny\nz");
  const map = new LineMap(doc, { cols: 6, tabSize: 4 });
  assert.equal(map.rowsOf(0), 3);
  assert.equal(map.rowOf(1), 3);
  assert.deepEqual(map.lineAt(4), { line: 2, sub: 0 });
  assert.deepEqual(map.lineAt(5), { line: 2, sub: 1 });
  assert.equal(map.row(2, 1).x, 2, "the hanging indent");
  const folded = new LineMap(doc, { cols: 6, tabSize: 4, hidden: [[1, 2]] });
  assert.equal(folded.rowOf(3), 3);
  assert.deepEqual(folded.lineAt(3), { line: 3, sub: 0 });
  assert.equal(folded.total, map.total - 1 - map.rowsOf(2));
  assert.equal(folded.rowOf(2), 0, "a hidden line answers its header's row");
  const plain = new LineMap(doc, { hidden: [[1, 2]] });
  assert.deepEqual(plain.lineAt(1), { line: 3, sub: 0 });
  assert.equal(plain.total, 3);
});

test("Up and Down move by wrapped rows and keep the column; clicks land on the row", () => {
  const doc = new Doc("aaaa bbbb cccc\nxy");
  const map = new LineMap(doc, { cols: 6, tabSize: 4 });
  let r = map.vertical(1, 1, null);
  assert.equal(r.pos, 6);
  r = map.vertical(r.pos, 1, r.goal);
  assert.equal(r.pos, 11);
  r = map.vertical(r.pos, 1, r.goal);
  assert.equal(r.pos, 16);
  assert.equal(map.colAt(0, 0, 40), 4, "past a row that wraps on: before its last character");
  assert.equal(map.colAt(0, 2, 40), 14);
  assert.equal(map.rowOfPos(12), 2);
});

test("a wrapped line keeps its rows' counts per block across edits", () => {
  const ed = core(Array.from({ length: 1000 }, (_, i) => (i % 10 ? "x" : "word ".repeat(30))).join("\n"));
  const map = new LineMap(ed.doc, { cols: 40, tabSize: 4 });
  const total = map.total;
  ed.setSelection(ed.doc.lineStart(500));
  ed.type("q");
  const again = new LineMap(ed.doc, { cols: 40, tabSize: 4 });
  assert.equal(again.total, total);
  ed.selectAll();
  ed.type("z");
  assert.equal(new LineMap(ed.doc, { cols: 40, tabSize: 4 }).total, 1);
});

test("hidden runs merge nested folds", () => {
  const ed = core("a\nb\nc\nd\ne\nf");
  ed.fold(0, 4);
  ed.fold(1, 3);
  assert.deepEqual(hiddenRuns(ed.doc, ed.folds), [[1, 4]]);
});

test("indent guides: blank lines take the smaller neighbour", () => {
  const doc = new Doc("a\n    b\n\n    c\n\nd\n\tx");
  assert.deepEqual(lineIndents(doc, 0, 6, 4), [0, 4, 4, 4, 0, 0, 4]);
});

test("the status bar's numbers: bytes as saved, characters, sizes", () => {
  assert.equal(docBytes(new Doc("aé😀\r\nb")), 1 + 2 + 4 + 2 + 1);
  assert.equal(docBytes(new Doc("a\nb")), 3);
  assert.equal(countChars("a😀b"), 3);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
  assert.equal(new Doc("a\r\nb").eol, "\r\n");
  assert.equal(languageOf("x.tsx"), "tsx");
});

test("CRLF files keep CRLF through several cursors", () => {
  const ed = new EditorCore("a\r\nb\r\n", { indent: "  " });
  ed.setSelection(1);
  ed.toggleCursor(3);
  ed.type("!");
  assert.equal(ed.text(), "a!\r\nb!\r\n");
});

test("moving and duplicating lines with several cursors", () => {
  const ed = core("1\n2\n3\n4\n5");
  ed.setSelection(0);
  ed.toggleCursor(4);
  ed.moveLines(1);
  assert.equal(ed.text(), "2\n1\n4\n3\n5");
  assert.deepEqual(ed.sortedRanges().map((r) => ed.doc.lineAt(r.head)), [1, 3]);
  ed.undo();
  assert.equal(ed.text(), "1\n2\n3\n4\n5");
  ed.duplicateLines();
  assert.equal(ed.text(), "1\n1\n2\n3\n3\n4\n5");
});

test("rows at the end of a long tabbed line don't walk it from its start each time", () => {
  const text = "\t" + "word\t".repeat(20000);
  const doc = new Doc(text);
  const map = new LineMap(doc, { cols: 80, tabSize: 4 });
  const rows = map.rowsOf(0);
  const start = Date.now();
  for (let sub = rows - 30; sub < rows; sub++) {
    const r = map.row(0, sub);
    assert.ok(r.vTo - r.vFrom + r.x <= 80);
    const col = map.colAt(0, sub, 10);
    assert.equal(map.xOf(0, col).sub, sub);
  }
  assert.ok(Date.now() - start < 200, `took ${Date.now() - start} ms`);
  assert.equal(map.screenOf(0, text.length), visualCol(text, text.length, 4));
});

test("strict JSON gets no comments; JSONC and JSON5 take //", () => {
  const { ed, syntax } = parsed('{\n  "a": 1\n}', "json");
  assert.equal(commentStyle(syntax, ed.doc, 1, "json", "/x/package.json"), null);
  assert.deepEqual(commentStyle(syntax, ed.doc, 1, "json", "/x/settings.jsonc"), { line: "//" });
  assert.deepEqual(commentStyle(syntax, ed.doc, 1, "json", "/x/a.json5"), { line: "//" });
  const strict = core('{\n  "a": 1\n}');
  strict.setSelection(4);
  strict.toggleComment((line) => commentStyle(syntax, strict.doc, line, "json", "/x/package.json"));
  assert.equal(strict.text(), '{\n  "a": 1\n}');
});

test("JSX children take {/* */}, code around them keeps //", () => {
  for (const language of ["jsx", "tsx"]) {
    const source = [
      "function App() {",
      "  const x = 1;",
      "  return (",
      "    <div className=\"a\">",
      "      <span>hi</span>",
      "      plain text",
      "      {items.map((i) => (",
      "        <Item key={i} />",
      "      ))}",
      "      <br />",
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    const { ed, syntax } = parsed(source, language);
    const style = (line) => commentStyle(syntax, ed.doc, line, language, `/x/a.${language}`);
    const jsx = { block: ["{/*", "*/}"] };
    assert.deepEqual(style(1), { line: "//" }, `${language}: code`);
    assert.deepEqual(style(3), { line: "//" }, `${language}: the outer element is an expression`);
    assert.deepEqual(style(4), jsx, `${language}: a child element`);
    assert.deepEqual(style(5), jsx, `${language}: text`);
    assert.deepEqual(style(6), jsx, `${language}: a {…} child`);
    assert.deepEqual(style(7), { line: "//" }, `${language}: an element that starts an expression in {…}`);
    assert.deepEqual(style(9), jsx, `${language}: a self-closing child`);
    // Toggled on and off.
    ed.setSelection(ed.doc.lineStart(4) + 7);
    ed.toggleComment(style);
    assert.equal(ed.doc.line(4), "      {/* <span>hi</span> */}");
    ed.toggleComment(style);
    assert.equal(ed.doc.line(4), "      <span>hi</span>");
  }
});

test("brackets and quotes close themselves at line ends, at several cursors", () => {
  const ed = core("a\nb");
  ed.setSelection(1);
  ed.toggleCursor(3);
  ed.type("(");
  assert.equal(ed.text(), "a()\nb()");
  ed.newline();
  assert.equal(ed.text(), "a(\n  \n)\nb(\n  \n)");
  ed.undo();
  ed.undo();
  assert.equal(ed.text(), "a\nb");
  const one = core("x = \ny");
  one.setSelection(4);
  one.type('"');
  assert.equal(one.text(), 'x = ""\ny');
  one.type("[");
  assert.equal(one.text(), 'x = "["\ny', "inside a string's closer: no pair");
});

test("line ends: LF, CRLF, or Mixed when both are in the file", () => {
  assert.equal(docEol(new Doc("a\nb\n")), "LF");
  assert.equal(docEol(new Doc("a\r\nb\r\n")), "CRLF");
  assert.equal(docEol(new Doc("a\r\nb\nc")), "Mixed");
  assert.equal(docEol(new Doc("a\nb\r")), "LF", "a CR ending the file isn't a line end");
  const big = new Doc(Array.from({ length: 1000 }, () => "x").join("\n") + "\r\ny");
  assert.equal(docEol(big), "Mixed");
});
