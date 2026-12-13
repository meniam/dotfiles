// Saving on another machine (files/remote.js) with this computer standing in for it: a fake
// `hc` on PATH copies stdin to the temp file, and the exec double runs every command here,
// recording its arguments so the test can check the text never travels in them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteConflict, remoteHash, remoteWrite, sha256 } from "../files/remote.js";

function setup(t, hcBody = 'cat > "$5"') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "remote save-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const there = join(root, "machine");
  const stageDir = join(root, "stage");
  mkdirSync(bin);
  mkdirSync(there);
  writeFileSync(join(bin, "hc"), `#!/bin/sh\n[ "$1" = file ] && [ "$2" = write ] && [ "$3" = --on ] && [ "$4" = box ] || exit 2\n${hcBody}\n`);
  chmodSync(join(bin, "hc"), 0o755);
  const calls = [];
  const exec = async (command, args = [], options = {}) => {
    calls.push({ command, args, on: options.on ?? null });
    const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  const io = { exec, writeFile, unlink, stageDir };
  const temps = () => readdirSync(there).filter((name) => name.includes(".myazin-"));
  return { there, stageDir, calls, exec, io, temps };
}

test("a remote save replaces the file, keeps its mode and leaves no temp files", async (t) => {
  const { there, stageDir, calls, io, temps } = setup(t);
  const file = join(there, "notes.txt");
  writeFileSync(file, "old\n");
  chmodSync(file, 0o640);
  const text = "new text — secret ✓\r\nline two\n";
  const hash = await remoteWrite(io, { on: "box", path: file, text, expected: sha256("old\n") });
  assert.equal(hash, sha256(text));
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(statSync(file).mode & 0o777, 0o640);
  assert.deepEqual(temps(), []);
  assert.deepEqual(readdirSync(stageDir), []);
  assert.equal(statSync(stageDir).mode & 0o777, 0o700);
  // The text is in no command's arguments, here or there.
  for (const call of calls) assert.ok(!call.args.some((arg) => arg.includes("secret")), call.args.join(" "));
  // The upload runs here; prepare and commit run on the machine.
  assert.ok(calls.some((c) => c.on === null && c.args.some((a) => a.includes("hc file write"))));
  assert.ok(calls.filter((c) => c.on === "box").length >= 2);
});

test("a remote save through a link writes the linked file and keeps the link", async (t) => {
  const { there, io, temps } = setup(t);
  const real = join(there, "real.txt");
  const link = join(there, "link.txt");
  writeFileSync(real, "a");
  symlinkSync(real, link);
  await remoteWrite(io, { on: "box", path: link, text: "b", expected: sha256("a") });
  assert.equal(readFileSync(real, "utf8"), "b");
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.deepEqual(temps(), []);
});

test("a file changed on the machine is a conflict carrying its hash, and nothing is written", async (t) => {
  const { there, io, temps, exec } = setup(t);
  const file = join(there, "a.txt");
  writeFileSync(file, "theirs");
  await assert.rejects(
    remoteWrite(io, { on: "box", path: file, text: "mine", expected: sha256("loaded") }),
    (error) => error instanceof RemoteConflict && error.hash === sha256("theirs"),
  );
  assert.equal(readFileSync(file, "utf8"), "theirs");
  assert.deepEqual(temps(), []);
  // "Save mine over it" passes the conflict's hash back and succeeds.
  assert.equal(await remoteHash(exec, "box", file), sha256("theirs"));
  await remoteWrite(io, { on: "box", path: file, text: "mine", expected: sha256("theirs") });
  assert.equal(readFileSync(file, "utf8"), "mine");
});

test("a text that arrives cut short changes nothing", async (t) => {
  const { there, io, temps } = setup(t, 'head -c 3 > "$5"');
  const file = join(there, "a.txt");
  writeFileSync(file, "before");
  await assert.rejects(remoteWrite(io, { on: "box", path: file, text: "a longer text", expected: sha256("before") }));
  assert.equal(readFileSync(file, "utf8"), "before");
  assert.deepEqual(temps(), []);
});

test("bad machines, relative paths, missing files and stale hashes are refused before writing", async (t) => {
  const { there, io } = setup(t);
  const file = join(there, "a.txt");
  writeFileSync(file, "x");
  await assert.rejects(remoteWrite(io, { on: "--evil", path: file, text: "y", expected: sha256("x") }));
  await assert.rejects(remoteWrite(io, { on: null, path: file, text: "y", expected: sha256("x") }));
  await assert.rejects(remoteWrite(io, { on: "box", path: "a.txt", text: "y", expected: sha256("x") }));
  await assert.rejects(remoteWrite(io, { on: "box", path: file, text: "y", expected: "nope" }));
  await assert.rejects(remoteWrite(io, { on: "box", path: join(there, "gone.txt"), text: "y", expected: sha256("x") }));
  await assert.rejects(remoteWrite(io, { on: "box", path: file, text: "a\0b", expected: sha256("x") }));
  assert.equal(readFileSync(file, "utf8"), "x");
  assert.ok(!existsSync(join(there, "gone.txt")));
});
