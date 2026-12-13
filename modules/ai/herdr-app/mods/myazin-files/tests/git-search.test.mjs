import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeFound, pathMatches, readSearch, wordsOf } from "../changes/git/search.js";

const commit = (hash, at) => ({ hash, at });

test("a path matches when it holds every word, case aside", () => {
  assert.equal(pathMatches("src/Foo/test.js", wordsOf("foo  TEST")), true);
  assert.equal(pathMatches("src/foo.js", wordsOf("foo test")), false);
  assert.equal(pathMatches("anything", wordsOf("  ")), true);
});

test("the merge puts the hash first, drops repeats and sorts newest first", () => {
  const { commits, done } = mergeFound([commit("h", 1)], [commit("a", 5), commit("h", 1)], [commit("b", 7), commit("a", 5)], 10);
  assert.deepEqual(commits.map((c) => c.hash), ["h", "b", "a"]);
  assert.equal(done, true);
});

test("a list cut at the limit stops the merge at its oldest commit", () => {
  const message = [commit("m1", 100), commit("m2", 90)];
  const author = [commit("a1", 95), commit("a2", 10)];
  const { commits, done } = mergeFound([], message, author, 2);
  // a2 is older than m2, the last of a cut list: commits between them may be unread.
  assert.deepEqual(commits.map((c) => c.hash), ["m1", "a1", "m2"]);
  assert.equal(done, false);
});

test("the search asks Git apart for message and author, and looks up a hash", async () => {
  const calls = [];
  const record = (hash, at, subject) => `${hash}\0${hash.slice(0, 7)}\0Ann\0a@x\0${at}\0\0${subject}\0\x1e`;
  const git = async (args) => {
    calls.push(args);
    if (args[0] === "rev-parse") return { code: 0, stdout: "abcdef1234\n" };
    if (args.includes("abcdef1234")) return { code: 0, stdout: record("abcdef1234", 1, "by hash") };
    if (args.some((a) => a.startsWith("--grep="))) return { code: 0, stdout: record("1111111111", 3, "msg") };
    return { code: 0, stdout: "" };
  };
  const { commits, done } = await readSearch(git, " abcdef ", 50);
  assert.deepEqual(commits.map((c) => c.subject), ["by hash", "msg"]);
  assert.equal(done, true);
  assert.ok(calls.some((a) => a.includes("--grep=abcdef") && a.includes("--fixed-strings")));
  assert.ok(calls.some((a) => a.includes("--author=abcdef")));
  assert.ok(calls.some((a) => a[0] === "rev-parse" && a.includes("abcdef^{commit}")));
});
