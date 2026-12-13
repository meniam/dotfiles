import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUSY, COMMIT, CONFLICT, sha256 } from "../files/remote.js";

test("a second remote save leaves the first writer's lock and text intact", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "files-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "note.txt");
  const lock = path + ".myazin-save.lock";
  const temp = join(dir, ".note.txt.myazin-ABC123");
  const commit = (expected) => {
    writeFileSync(temp, "second");
    const result = spawnSync("sh", ["-c", COMMIT, "test", temp, path, sha256(expected), sha256("second")]);
    assert.equal(existsSync(temp), false);
    return result.status;
  };
  writeFileSync(path, "first");
  mkdirSync(lock);
  assert.equal(commit("first"), BUSY);
  assert.equal(readFileSync(path, "utf8"), "first");
  rmdirSync(lock);
  assert.equal(commit("stale"), CONFLICT);
  assert.equal(existsSync(lock), false);
  assert.equal(commit("first"), 0);
  assert.equal(readFileSync(path, "utf8"), "second");
  assert.equal(existsSync(lock), false);
});
