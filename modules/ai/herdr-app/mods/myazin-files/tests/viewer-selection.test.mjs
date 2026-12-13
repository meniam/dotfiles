import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRows, fileLinesOf } from "../files/model.js";
import { load } from "./load.mjs";

function preview(text, hunks = []) {
  const { viewerMethods } = load("views/viewer.js", "viewerMethods", {
    buildRows, fileLinesOf, codeSize: () => 14, settings: () => ({ zoom: 2 }),
  });
  const v = {
    ...viewerMethods, text, hunks, openHunks: new Set(), codeCharW: 8,
    linesScroll: { offset: () => ({ y: v.scroll ?? 0 }) },
    codeFocus: { focus() { v.focused = true; } },
  };
  v.lineLayout(v.fileLines());
  const cx = { notify() {}, stop_propagation() {}, write_to_clipboard(s) { v.clip = s; } };
  const at = (col, y) => ({ local_position: { x: 2 * (52 + col * 8), y: 2 * y } });
  v.down = (col, y, clicks = 1, shift = false) => v.lineDown({ ...at(col, y), click_count: clicks, modifiers: { shift } }, cx);
  v.move = (col, y) => v.lineMove({ ...at(col, y), pressed_button: "left" }, cx);
  v.key = (key, modifiers = { platform: true }) => v.lineKey({ key, modifiers }, cx);
  return v;
}

test("dragging backward across lines copies original tabs without line numbers", () => {
  const v = preview("zero\nfirst\n\tsecond\nlast");
  v.scroll = 22;
  v.down(7, 25);
  v.move(1, 2);
  assert.ok(v.focused && v.lineMoved);
  v.key("c");
  assert.equal(v.clip, "irst\n\tsec");
  v.key("escape", {});
  assert.equal(v.lineRange(), null);
  v.key("a");
  v.key("c");
  assert.equal(v.clip, v.text);
});

test("word, line and shift-click selection respect short Git marker rows", () => {
  const v = preview("one\nПривет мир\nthree", [{ kind: "removed", line: 1, oldStart: 2, old: ["old"] }]);
  v.down(2, 31, 2);
  v.key("c", { control: true });
  assert.equal(v.clip, "Привет");
  v.down(3, 32, 3);
  v.key("c");
  assert.equal(v.clip, "Привет мир");
  v.down(1, 1);
  v.down(2, 32, 1, true);
  v.key("c");
  assert.equal(v.clip, "ne\nПр");
  const layout = v.lineLayoutCache;
  assert.equal(v.lineLayout(v.fileLines()), layout);
  v.text = "replacement";
  v.lineLayout(v.fileLines());
  assert.equal(v.lineRange(), null);
});
