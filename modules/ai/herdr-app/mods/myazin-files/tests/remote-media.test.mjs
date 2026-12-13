import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteMedia } from "../files/remote-media.js";

test("remote preview transfers a changed file once and keeps its copy private", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "files-preview-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = { path: join(dir, "it's a test.pdf"), on: "fixture" };
  const bytes = Buffer.from("%PDF-1.6\n" + "page".repeat(8192));
  await writeFile(file.path, bytes);
  let downloads = 0;
  const io = { writeFile, unlink, exec(command, args, opts) {
    if (args[2] === "media") {
      assert.equal(opts.on, "fixture");
      if (args[1].includes("base64")) downloads++;
    } else assert.equal(opts.on, undefined);
    const { status, stdout } = spawnSync(command, args, { encoding: "utf8" });
    return { code: status, stdout };
  }};
  const get = (old) => remoteMedia(io, file, "vtest", join(dir, "cache"), old);
  const a = await get();
  const copy = join(dir, "cache", a.name);
  assert.deepEqual(await readFile(copy), bytes);
  assert.equal((await stat(copy)).mode & 0o077, 0);
  assert.equal(await get(a), a);
  assert.equal(downloads, 1);
  await writeFile(file.path, "%PDF-1.7\n");
  assert.notEqual((await get(a)).name, a.name);
  assert.equal(downloads, 2);
  await writeFile(file.path, Buffer.alloc(5 * 1024 * 1024 + 1));
  await assert.rejects(get(), /5 MiB/);
  assert.equal(downloads, 2);
});

test("remote preview rejects a truncated transfer, invalid data and a missing machine", async () => {
  const file = { path: "/dir/image.png", on: "fixture" };
  let size = 10;
  const io = { exec: async (_, args) => ({ code: 0, stdout: args[1].includes("base64") ? "AAAA" : size + " stamp" }) };
  const get = () => remoteMedia(io, file, "vtest", "/cache");
  await assert.rejects(get(), /Incomplete/);
  size = 3;
  await assert.rejects(get(), /Invalid/);
  file.on = null;
  await assert.rejects(get(), /Invalid/);
});
