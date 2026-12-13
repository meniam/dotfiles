import test from "node:test";
import assert from "node:assert/strict";
import { deletePath, editManifest, editSettings, flatten, getPath, problemWith, rebind, setPath } from "../model.js";

test("settings paths use only own properties", () => {
  const parent = { group: { keep: true } };
  const settings = Object.create(parent);
  assert.equal(getPath(settings, "group.keep"), undefined);
  deletePath(settings, "group.keep");
  setPath(settings, "group.other", true);
  assert.deepEqual(parent.group, { keep: true });
  setPath(settings, "__proto__.name", "literal");
  assert.equal(Object.getPrototypeOf(settings), parent);
  assert.equal(getPath(settings, "__proto__.name"), "literal");
  deletePath(settings, "__proto__.name");
  assert.equal(getPath(settings, "__proto__"), undefined);
  assert.equal(flatten(JSON.parse('{"__proto__":42}')).__proto__, 42);
});

test("inherited names are neither choices nor existing shortcuts", () => {
  assert.ok(problemWith({ type: "choice", choices: {} }, "constructor"));
  const first = rebind({}, {}, "open", "__proto__");
  assert.equal(first.took, null);
  const second = rebind(first.keys, first.displaced, "other", "__proto__");
  const last = rebind(second.keys, second.displaced, "other", "constructor");
  assert.equal(last.keys.global.__proto__, "open");
  assert.equal(last.keys.global.constructor, "other");
  assert.deepEqual(last.displaced, {});
});

test("batch edits preserve unrelated data and prune empty settings", () => {
  const raw = '{"title":"Demo","settings":{"group":{"a":1,"b":2},"json":"{}"}}';
  const edits = [
    [{ key: "group.a", default: 0 }, 0],
    [{ key: "group.b" }, undefined],
    [{ key: "json", type: "json", default: '{"a":1,"b":2}' }, '{"b":2,"a":1}'],
  ];
  assert.equal(editSettings(raw, edits), '{\n  "title": "Demo"\n}\n');
  edits.push([{ key: "group.new" }, false]);
  assert.equal(editSettings(raw, edits), edits.reduce((text, [f, v]) => editManifest(text, f, v), raw));
});
