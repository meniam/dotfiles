import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorCore } from "../editor/core.js";
import { applyFormat, toggleInline, toggleLink, toggleList } from "../editor/format.js";

const editor = (text, anchor, head = anchor) => {
  const ed = new EditorCore(text);
  ed.setSelection(anchor, head);
  return ed;
};

test("bold, italic, code and strike wrap a selection and the same command unwraps it", () => {
  for (const [kind, m] of [["bold", "**"], ["italic", "*"], ["code", "`"], ["strike", "~~"]]) {
    const ed = editor("say hello now", 4, 9);
    assert.equal(toggleInline(ed, kind), true);
    assert.equal(ed.text(), `say ${m}hello${m} now`);
    assert.equal(ed.selectedText(), "hello");
    toggleInline(ed, kind);
    assert.equal(ed.text(), "say hello now");
    assert.equal(ed.selectedText(), "hello");
  }
});

test("a cursor inside a word formats the word, an empty spot gets a pair to type into", () => {
  const ed = editor("one two", 5);
  toggleInline(ed, "bold");
  assert.equal(ed.text(), "one **two**");
  const cyrillic = editor("мой редактор тут", 5);
  applyFormat(cyrillic, "bold");
  assert.equal(cyrillic.text(), "мой **редактор** тут");
  applyFormat(cyrillic, "bold");
  assert.equal(cyrillic.text(), "мой редактор тут");
  const blank = editor("a  b", 2);
  toggleInline(blank, "italic");
  assert.equal(blank.text(), "a ** b");
  assert.equal(blank.head, 3);
  blank.type("x");
  assert.equal(blank.text(), "a *x* b");
});

test("italic and bold tell their asterisks apart", () => {
  const ed = editor("**word**", 2, 6);
  toggleInline(ed, "italic");
  assert.equal(ed.text(), "***word***");
  toggleInline(ed, "bold");
  assert.equal(ed.text(), "*word*");
  toggleInline(ed, "italic");
  assert.equal(ed.text(), "word");
  const inside = editor("**word**", 0, 8);
  toggleInline(inside, "bold");
  assert.equal(inside.text(), "word");
});

test("formatting is one undo step across several cursors", () => {
  const ed = editor("alpha beta gamma", 0, 5);
  ed.setRanges([{ anchor: 0, head: 5, primary: true }, { anchor: 11, head: 16 }]);
  toggleInline(ed, "code");
  assert.equal(ed.text(), "`alpha` beta `gamma`");
  assert.equal(ed.dirty, true);
  ed.undo();
  assert.equal(ed.text(), "alpha beta gamma");
  assert.equal(ed.dirty, false);
  ed.redo();
  assert.equal(ed.text(), "`alpha` beta `gamma`");
});

test("links take the selection as text, a URL as target, and come off whole", () => {
  const ed = editor("see docs here", 4, 8);
  toggleLink(ed);
  assert.equal(ed.text(), "see [docs](url) here");
  assert.equal(ed.selectedText(), "url");
  const url = editor("https://example.com", 0, 19);
  toggleLink(url);
  assert.equal(url.text(), "[](https://example.com)");
  assert.equal(url.head, 1);
  const whole = editor("[a](b)", 0, 6);
  toggleLink(whole);
  assert.equal(whole.text(), "a");
  const across = editor("a\nb", 0, 3);
  assert.equal(toggleLink(across), false);
});

test("lists, numbers and tasks toggle on the touched lines and keep indentation", () => {
  const ed = editor("one\n\n  two\nthree", 0, 15);
  toggleList(ed, "bullet");
  assert.equal(ed.text(), "- one\n\n  - two\n- three");
  toggleList(ed, "bullet");
  assert.equal(ed.text(), "one\n\n  two\nthree");
  toggleList(ed, "numbered");
  assert.equal(ed.text(), "1. one\n\n  2. two\n3. three");
  toggleList(ed, "task");
  assert.equal(ed.text(), "- [ ] one\n\n  - [ ] two\n- [ ] three");
  toggleList(ed, "task");
  assert.equal(ed.text(), "one\n\n  two\nthree");
  const done = editor("- [x] shipped", 3);
  toggleList(done, "bullet");
  assert.equal(done.text(), "- shipped");
  const empty = editor("", 0);
  applyFormat(empty, "task");
  assert.equal(empty.text(), "- [ ] ");
  assert.equal(empty.head, 6);
  empty.undo();
  assert.equal(empty.text(), "");
});

test("unknown commands change nothing", () => {
  const ed = editor("x", 0, 1);
  assert.equal(applyFormat(ed, "nope"), false);
  assert.equal(ed.text(), "x");
});
