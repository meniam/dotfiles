import { kindOf, DRAWN } from "../files/kinds.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorCore } from "../editor/core.js";
import { markdownBlocks, markdownImages, parentOf } from "../files/model.js";
import { load } from "./load.mjs";

function sideView(text) {
  const { viewerMethods } = load("views/viewer.js", "viewerMethods", { kindOf, DRAWN, markdownBlocks, markdownImages, parentOf, Date });
  const ed = new EditorCore(text);
  const entry = { side: true };
  const view = {
    ...viewerMethods,
    file: { path: "/repo/doc.md", root: "/repo" },
    text,
    ed,
    edReadOnly: false,
    edLanguage: "markdown",
    viewerEntry: () => entry,
    showsPreview: () => false,
  };
  return { view, ed, entry };
}

test("the preview beside the editor shows unsaved edits, the file view doesn't", () => {
  const { view, ed, entry } = sideView("# Title\n");
  assert.equal(view.sideOn(), true);
  ed.setSelection(ed.doc.length);
  ed.type("x");
  view.sideSnap = null;
  assert.equal(view.previewText(), "# Title\nx");
  assert.ok(view.previewBlocks().some((b) => (b.text ?? "").includes("x")));
  // Off, or read-only, or not Markdown: the file as read.
  entry.side = false;
  assert.equal(view.sideOn(), false);
  assert.equal(view.previewText(), "# Title\n");
  entry.side = true;
  view.edReadOnly = true;
  assert.equal(view.sideOn(), false);
});

test("typing takes a new snapshot at most every 150 ms", () => {
  const { view, ed } = sideView("a");
  const first = view.previewText();
  ed.setSelection(1);
  ed.type("b");
  assert.equal(view.previewText(), first);
  view.sideSnap.at -= 200;
  assert.equal(view.previewText(), "ab");
});

test("edits that keep the same pictures keep the same media list", () => {
  const { view, ed } = sideView("![a](a.png)\n\ntext");
  view.sideSnap = null;
  const before = view.markdownSources();
  assert.equal(before.length, 1);
  ed.setSelection(ed.doc.length);
  ed.type("!");
  view.sideSnap = null;
  assert.equal(view.markdownSources(), before);
  ed.type("\n![b](https://x.test/b.png)");
  view.sideSnap = null;
  const after = view.markdownSources();
  assert.notEqual(after, before);
  assert.equal(after.length, 2);
});
