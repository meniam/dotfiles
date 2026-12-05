// The editor's core (editor/core.js) and colours (editor/language.js), without Herdr.
// Run: node --test modules/ai/herdr-app/mods/myazin-files/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorCore, detectIndent } from "../editor/core.js";
import { Doc, colAtVisual, visualCol } from "../editor/doc.js";
import { Syntax, languageOf, parserFor } from "../editor/language.js";
import { colAt, layoutLine, placeOf, spanRows } from "../editor/layout.js";
import { syntaxColors, tokenizeLine } from "../syntax.js";

// Text with `|` for the cursor, or `[` and `]` around a selection (anchor first).
function make(marked, options = {}) {
  const cursor = marked.indexOf("|");
  const text = marked.replace(/[|[\]]/g, "");
  const core = new EditorCore(text, { indent: "  ", ...options });
  if (cursor >= 0) core.setSelection(cursor);
  else core.setSelection(marked.indexOf("["), marked.indexOf("]") - 1);
  return core;
}

const show = (core) => {
  const text = core.text();
  if (core.empty) return text.slice(0, core.head) + "|" + text.slice(core.head);
  return text.slice(0, core.from) + "[" + text.slice(core.from, core.to) + "]" + text.slice(core.to);
};

test("doc keeps line starts through edits", () => {
  const doc = new Doc("ab\ncd\nef");
  assert.equal(doc.length, 8);
  assert.deepEqual(doc.lineCol(4), { line: 1, col: 1 });
  doc.replace(1, 4, "X\nY\nZ");
  assert.equal(doc.text(), "aX\nY\nZd\nef");
  assert.equal(doc.lineStart(3), doc.text().lastIndexOf("ef"));
  assert.equal(doc.slice(2, 7), "\nY\nZd");
});

test("CRLF files save with CRLF", () => {
  const doc = new Doc("a\r\nb\r\n");
  assert.deepEqual(doc.lines, ["a", "b", ""]);
  assert.equal(doc.text(), "a\r\nb\r\n");
});

test("tabs count as columns on screen", () => {
  assert.equal(visualCol("\tx", 1, 4), 4);
  assert.equal(visualCol("a\tx", 2, 4), 4);
  assert.equal(colAtVisual("\tx", 4, 4), 1);
  assert.equal(colAtVisual("\tx", 1, 4), 0);
});

test("typing joins into one undo step", () => {
  const core = make("|");
  for (const ch of "hello") core.type(ch);
  assert.equal(core.text(), "hello");
  core.undo();
  assert.equal(core.text(), "");
  core.redo();
  assert.equal(show(core), "hello|");
});

test("saving ends the typing step", () => {
  const core = make("|");
  core.type("a");
  core.markSaved();
  assert.equal(core.dirty, false);
  core.type("b");
  assert.equal(core.dirty, true);
  core.undo();
  assert.equal(core.text(), "a");
  assert.equal(core.dirty, false);
});

test("brackets and quotes close themselves and step over", () => {
  const core = make("f|");
  core.type("(");
  assert.equal(show(core), "f(|)");
  core.type(")");
  assert.equal(show(core), "f()|");
  const q = make("x = |");
  q.type('"');
  assert.equal(show(q), 'x = "|"');
  const word = make("don|");
  word.type("'");
  assert.equal(show(word), "don'|");
});

test("a bracket wraps the selection", () => {
  const core = make("[abc]");
  core.type("(");
  assert.equal(show(core), "([abc])");
});

test("backspace between a pair deletes both", () => {
  const core = make("f(|)");
  core.backspace();
  assert.equal(show(core), "f|");
});

test("enter indents after an opener and splits a pair", () => {
  const core = make("if (x) {|}");
  core.newline();
  assert.equal(show(core), "if (x) {\n  |\n}");
  const deeper = make("  call(|");
  deeper.newline();
  assert.equal(show(deeper), "  call(\n    |");
  const py = make("def f():|", { colonIndent: true, indent: "    " });
  py.newline();
  assert.equal(show(py), "def f():\n    |");
});

test("a closer typed first on a line outdents", () => {
  const core = make("{\n    |", { indent: "  " });
  core.type("}");
  assert.equal(show(core), "{\n  }|");
});

test("tab and shift-tab over lines", () => {
  const core = make("[a\nb]\nc");
  core.indent();
  assert.equal(core.text(), "  a\n  b\nc");
  core.outdent();
  assert.equal(core.text(), "a\nb\nc");
  const at = make("x|");
  at.indent();
  assert.equal(show(at), "x |");
});

test("smart backspace removes one indent", () => {
  const core = make("    |x", { indent: "  " });
  core.backspace();
  assert.equal(show(core), "  |x");
});

test("up and down keep the column", () => {
  const core = make("abcdef|\nab\nabcdefgh");
  core.move("down");
  assert.equal(core.head, core.doc.posOf(1, 2));
  core.move("down");
  assert.equal(core.head, core.doc.posOf(2, 6));
});

test("home goes to the first non-blank, then the start", () => {
  const core = make("   ab|c");
  core.move("lineStart");
  assert.equal(show(core), "   |abc");
  core.move("lineStart");
  assert.equal(show(core), "|   abc");
});

test("word moves", () => {
  const core = make("|foo.bar  baz");
  core.move("wordRight");
  assert.equal(show(core), "foo|.bar  baz");
  core.move("wordRight");
  assert.equal(show(core), "foo.|bar  baz");
  core.move("wordRight", { select: true });
  assert.equal(show(core), "foo.[bar]  baz");
});

test("copy and paste a whole line", () => {
  const core = make("one|\ntwo");
  const text = core.copyText();
  assert.equal(text, "one\n");
  core.move("down");
  core.paste(text);
  assert.equal(core.text(), "one\none\ntwo");
});

test("cut a line with nothing selected", () => {
  const core = make("a\nb|b\nc");
  assert.equal(core.cut(), "bb\n");
  assert.equal(show(core), "a\nc|");
  const last = make("a\nb|");
  last.cut();
  assert.equal(show(last), "a|");
});

test("move and duplicate lines", () => {
  const core = make("a\nb|\nc");
  core.moveLines(-1);
  assert.equal(show(core), "b|\na\nc");
  core.duplicateLines();
  assert.equal(show(core), "b\nb|\na\nc");
});

test("find, replace and replace all", () => {
  const core = make("|foo Foo foo");
  assert.equal(core.findAll("foo").matches.length, 3);
  assert.equal(core.findAll("foo", { caseSensitive: true }).matches.length, 2);
  core.findNext("foo", { caseSensitive: true });
  assert.equal(show(core), "[foo] Foo foo");
  core.replaceOne("foo", "x", { caseSensitive: true });
  assert.equal(show(core), "x Foo [foo]");
  assert.equal(core.replaceAll("(f)oo", "$1u", { regex: true }), 2);
  assert.equal(core.text(), "x Fu fu");
  core.undo();
  assert.equal(core.text(), "x Foo foo");
  assert.match(core.findAll("(", { regex: true }).error, /./);
});

test("bracket matching skips strings", () => {
  const core = make("f(a, ')', b)|");
  const skip = (pos) => {
    const text = core.text();
    return pos > text.indexOf("'") && pos < text.lastIndexOf("'");
  };
  assert.deepEqual(core.matchBracket(skip), { from: 11, to: 1 });
});

test("indent is read from the file", () => {
  assert.equal(detectIndent(["a", "    b", "        c", "    d"]), "    ");
  assert.equal(detectIndent(["a", "\tb", "\t\tc"]), "\t");
  assert.equal(detectIndent(["a", "b"], "  "), "  ");
});

test("languages by file name", () => {
  assert.equal(languageOf("/x/a.tsx"), "tsx");
  assert.equal(languageOf("/x/README.md"), "markdown");
  assert.equal(languageOf("/x/Makefile"), null);
  for (const name of ["js", "jsx", "ts", "tsx", "css", "scss", "html", "php", "markdown", "python", "json", "yaml", "xml", "go", "rust"])
    assert.ok(parserFor(name), name);
});

test("colours follow edits", () => {
  const core = new EditorCore("const a = 1;\n// note\nfunction f() {}\n");
  const syntax = new Syntax(parserFor("ts"));
  syntax.edit([], core.doc.input());
  assert.ok(syntax.ensure(core.doc.length, 1000));
  let runs = syntax.lineRuns(core.doc, 0, 2);
  assert.deepEqual(runs[0].find((r) => r.kind === "keyword"), { from: 0, to: 5, kind: "keyword" });
  assert.equal(runs[1][0].kind, "comment");
  assert.ok(runs[2].some((r) => r.kind === "function"));
  core.setSelection(0);
  core.type("/");
  core.type("/");
  syntax.edit(core.takeChanges(), core.doc.input());
  assert.ok(syntax.ensure(core.doc.length, 1000));
  runs = syntax.lineRuns(core.doc, 0, 0);
  assert.equal(runs[0][0].kind, "comment");
});

test("php, html and markdown nest other languages", () => {
  const check = (name, text, word, kind) => {
    const core = new EditorCore(text);
    const syntax = new Syntax(parserFor(name));
    syntax.edit([], core.doc.input());
    syntax.ensure(core.doc.length, 1000);
    const at = text.indexOf(word);
    const { line, col } = core.doc.lineCol(at);
    const runs = syntax.lineRuns(core.doc, line, line)[0];
    assert.ok(runs.some((r) => r.from <= col && r.to > col && r.kind === kind), `${name}: ${word} as ${kind}`);
  };
  check("php", "<div><?php echo 'hi'; ?></div>", "echo", "keyword");
  check("php", "<div><?php echo 'hi'; ?></div>", "div", "tag");
  check("html", "<script>const x = 1;</script>", "const", "keyword");
  check("markdown", "# Title\n\n```ts\nlet x = 1;\n```\n", "let", "keyword");
  check("markdown", "# Title\n", "Title", "heading");
});

test("a big file parses the screen first, then the rest", () => {
  const text = Array.from({ length: 4000 }, (_, i) => `const v${i} = { a: [${i}], b: "s" };`).join("\n");
  const core = new EditorCore(text);
  const syntax = new Syntax(parserFor("ts"));
  syntax.edit([], core.doc.input());
  assert.ok(syntax.ensure(core.doc.lineEnd(60), 1000));
  assert.ok(syntax.treeLen < core.doc.length);
  while (!syntax.continue(20));
  assert.equal(syntax.treeLen, core.doc.length);
  const runs = syntax.lineRuns(core.doc, 3990, 3999);
  assert.equal(runs[9][0].kind, "keyword");
});

// ---- live markdown ----

const marksFor = (text) => {
  const core = new EditorCore(text);
  const syntax = new Syntax(parserFor("markdown"));
  syntax.edit([], core.doc.input());
  syntax.ensure(core.doc.length, 1000);
  return { core, syntax, marks: syntax.markdownMarks(core.doc), info: syntax.markdown(core.doc).info };
};

test("live markdown hides the markup", () => {
  const text = "# Title\nSome **bold** and [a link](http://x) `code`\n- item\n> quote\n---";
  const { core, marks } = marksFor(text);
  const shown = (i) => layoutLine(core.doc.line(i), marks.get(i) ?? []).shown;
  assert.equal(shown(0), "Title");
  assert.equal(shown(1), "Some bold and a link code");
  assert.equal(shown(2), "• item");
  assert.equal(shown(3), "│ quote");
  assert.match(shown(4), /^─{3,}$/);
});

test("live layout maps columns and clicks around hidden marks", () => {
  const { core, marks } = marksFor("x **bold** y");
  const layout = layoutLine(core.doc.line(0), marks.get(0));
  assert.equal(layout.shown, "x bold y");
  // A click just before `b` lands inside the markup, next to the letter.
  assert.equal(colAt(layout, 0, 2), 4);
  // Right after `d`, before the closing `**`.
  assert.equal(colAt(layout, 0, 6), 8);
  assert.deepEqual(placeOf(layout, 6), { row: 0, x: 4 });
});

test("long lines wrap after a space", () => {
  const layout = layoutLine("aaa bbb ccc ddd", [], 8);
  assert.deepEqual(layout.rows.map((r) => layout.shown.slice(r.start, r.end)), ["aaa bbb ", "ccc ddd"]);
  assert.deepEqual(placeOf(layout, 8), { row: 1, x: 0 });
  assert.equal(colAt(layout, 1, 3), 11);
  assert.equal(colAt(layout, 0, 20), 7);
  assert.deepEqual(spanRows(layout, 4, 11), [
    { row: 0, from: 4, to: 8 },
    { row: 1, from: 0, to: 3 },
  ]);
  const word = layoutLine("abcdefghijkl", [], 5);
  assert.deepEqual(word.rows.map((r) => word.shown.slice(r.start, r.end)), ["abcde", "fghij", "kl"]);
});

test("fences in a language Lezer lacks take the viewer's lexer", () => {
  const core = new EditorCore("```bash\n# note\nif true; then echo \"hi\"; fi\n```\n\n```text\nplain\n```\n");
  const syntax = new Syntax(parserFor("markdown"));
  syntax.edit([], core.doc.input());
  syntax.ensure(core.doc.length, 1000);
  const runs = syntax.lineRuns(core.doc, 0, core.doc.lineCount - 1);
  const kinds = (i) => runs[i].map((r) => `${r.kind}:${core.doc.line(i).slice(r.from, r.to)}`);
  assert.deepEqual(kinds(1), ["comment:# note"]);
  assert.deepEqual(kinds(2), ["control:if", "literal:true", "control:then", 'string:"hi"', "control:fi"]);
  assert.deepEqual(kinds(6), []);
});

test("a table's columns fit what shows: code and links lose their markup", () => {
  const { core, marks } = marksFor("| Module | Purpose |\n|---|---|\n| `ai` | Claude [docs](x.md) |\n");
  const shown = (i) => layoutLine(core.doc.line(i), marks.get(i) ?? [], Infinity).shown;
  assert.equal(shown(0), "│ Module │ Purpose     │");
  assert.equal(shown(1), "├────────┼─────────────┤");
  assert.equal(shown(2), "│ ai     │ Claude docs │");
});

test("`@path`, as CLAUDE.md includes a file, is a link outside code", () => {
  const core = new EditorCore("Read @AGENTS.md now.\n@~/.agents/AGENTS.md\n`@code.md` and @someone\n");
  const syntax = new Syntax(parserFor("markdown"));
  syntax.edit([], core.doc.input());
  syntax.ensure(core.doc.length, 1000);
  const links = (i) =>
    syntax.lineRuns(core.doc, 0, 2)[i].filter((r) => r.kind === "link").map((r) => core.doc.line(i).slice(r.from, r.to));
  assert.deepEqual(links(0), ["@AGENTS.md"]);
  assert.deepEqual(links(1), ["@~/.agents/AGENTS.md"]);
  assert.deepEqual(links(2), []);
  assert.equal(syntax.linkAt(core.doc, 7), "AGENTS.md");
  assert.equal(syntax.linkAt(core.doc, core.doc.lineStart(1) + 3), "~/.agents/AGENTS.md");
});

test("frontmatter is a YAML block, not a rule and a heading", () => {
  const { core, marks, info } = marksFor("---\nname: x\ndescription: y\n---\n\nText\n");
  const shown = (i) => layoutLine(core.doc.line(i), marks.get(i) ?? [], Infinity).shown;
  assert.equal(shown(0), "");
  assert.equal(shown(3), "");
  assert.equal(info.get(1).heading, undefined);
  assert.ok(info.get(1).front && info.get(2).code);
  // A lone `---` at the top, with nothing closing it, stays a rule.
  assert.equal(marksFor("---\nText\n").info.get(0)?.front, undefined);
});

test("Obsidian's callouts, wiki links and footnotes", () => {
  const text = "> [!warning] Careful\n> body\n\nSee [[Note#H|shown]] and [^1].\n\n[^1]: The note.\n<!-- c -->\n";
  const { core, marks, info, syntax } = marksFor(text);
  const shown = (i) => layoutLine(core.doc.line(i), marks.get(i) ?? [], Infinity).shown;
  assert.equal(shown(0), "  Careful");
  assert.equal(shown(1), "body");
  assert.deepEqual(info.get(0).callout, { color: "yellow", icon: "triangle-alert", head: true, fold: "", last: 1 });
  assert.ok(info.get(1).callout.end);
  assert.equal(shown(3), "See shown and ¹.");
  assert.equal(shown(5), "¹ The note.");
  assert.ok(info.get(6).bare);
  assert.equal(syntax.linkAt(core.doc, text.indexOf("shown")), "wiki:Note#H");
  assert.equal(syntax.linkAt(core.doc, text.indexOf("[^1]")), "footnote:1");
  assert.equal(syntax.footnoteAt(core.doc, "1"), text.indexOf("[^1]:"));
  assert.equal(syntax.footnoteAt(core.doc, "1", true), text.indexOf("[^1]"));
});

test("a footnote goes on over indented lines; a callout knows its fold", () => {
  const { core, marks, info } = marksFor("> [!note]- Folded\n> body\n\n[^1]: First\n    goes on\n\n    second\n\nEnd\n");
  const shown = (i) => layoutLine(core.doc.line(i), marks.get(i) ?? [], Infinity).shown;
  assert.deepEqual(info.get(0).callout, { color: "blue", icon: "pencil", head: true, fold: "-", last: 1 });
  assert.equal(info.get(1).callout.of, 0);
  assert.equal(info.get(3).join, 4);
  assert.equal(shown(6), "second");
  assert.equal(shown(8), "End");
});

test("Obsidian's picture embeds are pictures; a note embed isn't", async () => {
  const { imageLine } = await import("../files/model.js");
  assert.deepEqual(imageLine("![[cat.png|300]]", new Map(), "/n").items, [{ alt: "", path: "/n/cat.png", href: null, width: 300, height: undefined }]);
  assert.equal(imageLine("![[Note]]", new Map(), "/n"), null);
});

// The lexer's kinds follow VS Code's: flow keywords apart from declarations, names as
// variables and properties, literals apart from UPPER_CASE constants.
test("the lexer tells flow keywords from declarations and colours names", () => {
  const kinds = (line, language) => tokenizeLine(line, language).runs.filter((r) => r.kind).map((r) => `${r.kind}:${r.text}`);
  assert.deepEqual(kinds("import a from 'x'; const n = a.len + MAX; if (n) return null", "ts"), [
    "control:import", "variable:a", "control:from", "string:'x'", "keyword:const", "variable:n", "variable:a",
    "property:len", "constant:MAX", "control:if", "variable:n", "control:return", "literal:null",
  ]);
  assert.deepEqual(kinds("def run(self, n): return None", "py"), [
    "keyword:def", "function:run", "keyword:self", "variable:n", "control:return", "literal:None",
  ]);
  assert.deepEqual(kinds("<?php echo $this->name; ?>", "php"), ["tag:<?php", "keyword:echo", "keyword:$this", "property:name", "tag:?>"]);
  assert.deepEqual(kinds('for d in "$DIR"; do echo ${x} $1; done', "sh"), [
    "control:for", "keyword:in", 'string:"$DIR"', "control:do", "variable:${x}", "variable:$1", "control:done",
  ]);
  assert.deepEqual(kinds("name: true", "yaml"), ["tag:name", "literal:true"]);
  assert.deepEqual(kinds('{"a": null}', "json"), ['property:"a"', "literal:null"]);
  assert.deepEqual(kinds("const re = /ab+c/g", "js"), ["keyword:const", "variable:re", "regex:/ab+c/g"]);
});

test("the palette is VS Code's: Dark+ on a dark theme, Light+ on a light one", () => {
  assert.equal(syntaxColors({ background: "#14191e" }).control, "#c586c0");
  assert.equal(syntaxColors({ background: "#ffffff" }).control, "#af00db");
});
