import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, mkdirSync, symlinkSync, readFileSync } from "node:fs";
import { DEFAULT_SETTINGS } from "../defaults.js";

const script = fileURLToPath(new URL("../files/media.py", import.meta.url));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "media test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"),
    folder = join(repo, "docs"),
    cache = join(root, "cache");
  mkdirSync(folder, { recursive: true });
  const doc = join(folder, "a.md");
  writeFileSync(doc, "# Test");
  const read = (items, hosts = []) =>
    JSON.parse(
      execFileSync("python3", ["-I", "-B", "-S", script, cache, "vtest", doc, JSON.stringify({ items, hosts })], {
        encoding: "utf8",
      }),
    );
  return { root, repo, folder, cache, read };
}

test("Markdown resolves local links inside the Git root and rejects escapes", (t) => {
  const { root, repo, folder, cache, read } = setup(t);
  execFileSync("git", ["init", "-q", repo]);
  const inside = join(repo, "test.png"),
    outside = join(root, "other.png");
  writeFileSync(inside, png);
  writeFileSync(outside, png);
  symlinkSync(outside, join(folder, "escape.png"));
  symlinkSync(inside, join(folder, "ok.png"));
  const [a, b, c, d] = read(
    [inside, outside, join(folder, "escape.png"), join(folder, "ok.png")].map((path, slot) => ({ path, slot })),
  );
  assert.deepEqual(readFileSync(join(cache, a[0])), png);
  assert.equal(b, null);
  assert.equal(c, null);
  assert.ok(d[0].endsWith(".png"));
  assert.equal(read([{ slot: 0, path: inside, stamp: a[1] }])[0][0], null);
});

test("non-repository previews stay in the document directory, with file and pixel limits", (t) => {
  const { repo, folder, read } = setup(t);
  const large = Buffer.from(png);
  large.writeUInt32BE(50000, 16);
  large.writeUInt32BE(50000, 20);
  const files = [
    [join(repo, "parent.png"), png],
    [join(folder, "fake.png"), "<svg></svg>"],
    [join(folder, "oversized.png"), large],
    [join(folder, "long.jpg"), Buffer.alloc(8388609)],
    [join(folder, "empty.png"), ""],
  ];
  for (const [path, content] of files) writeFileSync(path, content);
  const results = read(files.map(([path], slot) => ({ path, slot })));
  assert.ok(results.every((item) => item === null));
  assert.equal(read(Array.from({ length: 50 }, (_, slot) => ({ path: files[0][0], slot }))).length, 32);
});

test("external images are opt-in, HTTPS-only and never use loopback or credentials", (t) => {
  const { read } = setup(t);
  assert.deepEqual(DEFAULT_SETTINGS.markdownImageHosts, []);
  const urls = [
    "https://not-allowed.invalid/x.png",
    "https://127.0.0.1/x.png",
    "http://127.0.0.1/x",
    "https://[::1]/x",
    "https://test@127.0.0.1/x",
  ];
  assert.ok(
    read(
      urls.map((url, slot) => ({ url, slot })),
      ["127.0.0.1", "::1"],
    ).every((item) => item === null),
  );
});
