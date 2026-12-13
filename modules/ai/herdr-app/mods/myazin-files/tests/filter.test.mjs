import { test } from "node:test";
import assert from "node:assert/strict";
import { findMatches, indexOf, MAX_INDEXED, MAX_MATCHES } from "../files/filter.js";

test("index skips empty and duplicate names and drops a partial last path", () => {
  assert.deepEqual(indexOf("./src/a\0\0.\0src/a\0src/b"), {
    files: ["src/a"], dirs: ["src"], capped: true,
  });
  const full = Array.from({ length: MAX_INDEXED }, (_, i) => String(i)).join("\0") + "\0";
  assert.equal(indexOf(full).capped, false);
  const extra = indexOf(full + "extra\0");
  assert.equal(extra.capped, true);
  assert.equal(extra.files.length, MAX_INDEXED);
});

test("a fuzzy hit can signal overflow and later exact hits still rank first", () => {
  const files = Array.from({ length: MAX_MATCHES }, (_, i) => "abc" + i);
  const search = (...extra) => findMatches({ files: files.concat(extra), dirs: [] }, "ab");
  assert.equal(search("unrelated").more, false);
  assert.equal(search("a-b").more, true);
  const result = search("a-b", "a_b", "ab");
  assert.equal(result.hits.length, MAX_MATCHES);
  assert.deepEqual(result.hits[0], { path: "ab", dir: false, marks: [0, 1] });
});

test("incremental ranking matches a fresh search through overflow, edits, paths and hidden entries", () => {
  const files = Array.from({length: 800}, (_, i) => "code/ab" + i);
  files.push("code/a-b-z", ".hidden/abc", "nested/folder/test.ts", "src/вид.js", "code/a b");
  const index = { files, dirs: ["code", "nested", "nested/folder", "src", ".hidden"] };
  for (const dotfiles of [true, false, true]) {
    for (const query of ["a", "ab", "abz", "ab", "abc", "a b", "a bz", "co", "code/", "code/a", "code/ab7", "в", "ви", "вид", "zero", "zeros"]) {
      assert.deepEqual(findMatches(index, query, { dotfiles }), findMatches({ ...index }, query, { dotfiles }));
    }
  }
});
