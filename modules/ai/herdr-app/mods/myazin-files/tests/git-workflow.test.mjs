import { load } from "./load.mjs";
import { mkdir, unlink, rmdir, writeFile } from "node:fs/promises";
import { oid } from "../changes/git/snapshot.js";
import { safePath } from "../changes/git/review.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkout, decodeStatus, guard, statusArgs } from "../changes/git/snapshot.js";
import { panelStatus, readLogStats, readStatus, readStashes } from "../changes/git/reads.js";
import { comparison, fileHistory, references, reviewText } from "../changes/git/review.js";
import { patches, applyHunk, discardCommand, gapBefore, patchParts, readContext } from "../changes/git/patch.js";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "files git-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const run = (cmd, args) => {
    try {
      return {
        code: 0,
        stdout: execFileSync(cmd, args, { cwd: root, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }),
      };
    } catch (e) {
      return { code: e.status, stderr: e.stderr, stdout: e.stdout };
    }
  };
  const git = async (args) => run("git", args);
  const shell = async (script, args) => run("sh", ["-c", script, "test", ...args]);
  const ok = (...args) => {
    const r = run("git", args);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  const path = "a [1].txt";
  const write = (p, value) => writeFileSync(join(root, p), value);
  ok("init", "-b", "main");
  ok("config", "user.name", "Test");
  ok("config", "user.email", "test@example.invalid");
  const original = Array.from({ length: 200 }, (_, i) => "line " + i + "\n").join("");
  write(path, original);
  write("b.txt", "clean\n");
  ok("add", "-A");
  ok("commit", "-m", "base");
  const snapshot = async () => ({ ...(await checkout(git)), meta: decodeStatus(await git(statusArgs)).meta });
  return { root, git, shell, run, ok, path, write, original, snapshot };
}

test("v2 preserves literal paths, index state and checkout identity", async (t) => {
  const { root, git, shell, ok, path, write, snapshot } = fixture(t);
  write(path, "changed");
  write("tab\tand\nnewline", "x");
  const scan = await panelStatus({ git }, "files", root, null);
  const info = await readStatus(git, null, scan.status);
  assert.equal(info.meta.branch, "main");
  assert.equal(info.meta.head, ok("rev-parse", "HEAD").trim());
  assert.equal(info.files.find((f) => f.path === path).unstaged, true);
  assert.equal(info.files.find((f) => f.path.includes("\n")).fresh, true);
  const shown = await snapshot();
  await guard(git, shell, shown);
  ok("add", "-A");
  await assert.rejects(guard(git, shell, shown, { index: true }), /index/);
  ok("switch", "-c", "next");
  await assert.rejects(guard(git, shell, shown), /HEAD/);
  const fresh = await snapshot();
  write(".git/MERGE_HEAD", fresh.meta.head + "\n");
  await assert.rejects(guard(git, shell, fresh), /in progress/);
});

test("commit totals count files and lines, a merge against its first parent", async (t) => {
  const { git, ok, write } = fixture(t);
  const hashes = [];
  const commit = (...args) => {
    ok("commit", ...args);
    hashes.push(ok("rev-parse", "HEAD").trim());
  };
  write("b.txt", "one\ntwo\n");
  write("c.txt", "new\n");
  ok("add", "-A");
  commit("-m", "two files");
  commit("--allow-empty", "-m", "empty");
  ok("switch", "-c", "side");
  write("d.txt", "1\n2\n");
  ok("add", "-A");
  commit("-m", "side");
  ok("switch", "main");
  ok("merge", "--no-ff", "-m", "merge", "side");
  hashes.push(ok("rev-parse", "HEAD").trim());
  const stats = await readLogStats(git, hashes);
  assert.deepEqual(hashes.map((hash) => stats.get(hash)), [
    { files: 2, add: 3, del: 1 },
    { files: 0, add: 0, del: 0 },
    { files: 1, add: 2, del: 0 },
    { files: 1, add: 2, del: 0 },
  ]);
});

test("stage and unstage one hunk, expand a gap, reject a stale patch", async (t) => {
  const { root, git, shell, ok, path, write, original } = fixture(t);
  const text = original.replace("line 8\n", "first\n").replace("line 170\n", "second\n");
  write(path, text);
  const raw = ok(...patches([], path));
  const parts = patchParts(raw);
  assert.equal(parts.starts.length, 2);
  const gap = gapBefore(parts, 1);
  assert.equal(gap.count, 80);
  const context = await readContext(shell, parts.oldBlob, gap);
  assert.equal(context[0], "line " + (gap.from - 1));
  const r = await applyHunk(git, shell, path, false, raw, 1);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(ok("show", ":" + path), original.replace("line 170\n", "second\n"));
  const staged = ok(...patches(["--cached"], path));
  assert.equal((await applyHunk(git, shell, path, true, staged, 0)).code, 0);
  assert.equal(ok("show", ":" + path), original);
  assert.equal(readFileSync(join(root, path), "utf8"), text);
  write(path, "different\n");
  await assert.rejects(applyHunk(git, shell, path, false, raw, 0), /changed/);
});

test("discard stashes just one literal file and rejects a shifted stash reference", async (t) => {
  const { root, git, shell, ok, path, write, snapshot } = fixture(t);
  write(path, "mine\n");
  write("b.txt", "other\n");
  ok(...discardCommand(path));
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "other\n");
  assert.equal(ok("show", "stash@{0}:" + path), "mine\n");
  const [stash] = await readStashes(git);
  const expected = await snapshot();
  ok("stash", "push", "-m", "later");
  await assert.rejects(guard(git, shell, expected, { refs: [[stash.ref, stash.hash]] }), /moved/);
  ok("stash", "apply", "stash@{1}");
  assert.equal(readFileSync(join(root, path), "utf8"), "mine\n");
});

test("branch review pins revisions and falls back when a checkpoint is outside the branch", async (t) => {
  const { git, ok, path, write } = fixture(t);
  ok("switch", "-c", "feature");
  ok("mv", path, "renamed.txt");
  ok("commit", "-m", "rename");
  const range = (point) => comparison(git, "refs/heads/main", "refs/heads/feature", point);
  const first = await range();
  assert.ok(first.files.length);
  assert.equal((await range(first)).files.length, 0);
  write("b.txt", "later\n");
  ok("commit", "-am", "next");
  const next = await range(first);
  assert.deepEqual(
    next.files.map((f) => f.path),
    ["b.txt"],
  );
  assert.ok(next.since);
  assert.ok((await range({ ...first, tip: "a".repeat(40) })).notice);
  assert.equal((await references(git)).find((r) => r.current).name, "feature");
  const history = await fileHistory(git, "renamed.txt", "HEAD", 100);
  assert.deepEqual(
    history.steps.map((s) => s.before),
    [path, path],
  );
  assert.match(
    reviewText(next, [{ path: "b.txt", tip: first.tip, side: "new", line: 1, excerpt: "x", text: "note" }]),
    /earlier revision/,
  );
});

test("linked worktree checks repo identity and resolves the shared refs directory", async (t) => {
  const { root, ok, git, shell, snapshot } = fixture(t);
  const work = join(root, "linked");
  ok("worktree", "add", "-b", "other", work, "HEAD");
  const other = (args) => git(["-C", work, ...args]);
  const here = await snapshot(),
    there = await checkout(other);
  assert.notEqual(here.dir, there.dir);
  assert.equal(there.common, here.common);
  await assert.rejects(guard(other, shell, here), /checkout/);
  ok("worktree", "remove", work);
  ok("switch", "--no-guess", "--", "other");
  assert.equal((await snapshot()).meta.branch, "other");
  ok("switch", "main");
  ok("branch", "-d", "--", "other");
});

test("staged and unstaged bytes can be recovered independently after discard", async (t) => {
  const { root, ok, path, write } = fixture(t);
  write(path, "staged\n");
  ok("add", "-A");
  write(path, "working\n");
  ok(...discardCommand(path));
  ok("stash", "apply", "--index", "stash@{0}");
  assert.equal(ok("show", ":" + path), "staged\n");
  assert.equal(readFileSync(join(root, path), "utf8"), "working\n");
  const name = "new [x] file.txt";
  write(name, "new\n");
  ok(...discardCommand(name));
  assert.equal(existsSync(join(root, name)), false);
  assert.equal(ok("show", "stash@{0}^3:" + name), "new\n");
});

test("image comparison snapshots both sides, reuses unchanged copies, then cleans up", async (t) => {
  const { root, ok, git, write, run } = fixture(t);
  const { pictures, releasePictures } = load("changes/git/pictures.js", "pictures,releasePictures", {
    appHome: () => root,
    unlink,
    rmdir,
    run: async (cmd, args) => run(cmd, args),
    safePath,
    oid,
  });
  const a = Buffer.from("89504e470d0a1a0a0001", "hex"),
    b = Buffer.from("89504e470d0a1a0a0002", "hex");
  write("test.png", a);
  ok("add", "-A");
  ok("commit", "-m", "image");
  write("test.png", b);
  const view = { root, git, path: "test.png", scope: "unstaged" };
  const doc = await pictures(view, {}, null);
  assert.deepEqual(readFileSync(join(root, doc.before)), a);
  assert.deepEqual(readFileSync(join(root, doc.after)), b);
  assert.equal(await pictures(view, {}, doc), doc);
  await releasePictures(doc);
  assert.equal(existsSync(doc.directory), false);
});

test("CI and commit generation only call the requested CLI and clean private input", async (t) => {
  const { root, run } = fixture(t);
  let cli = "", sent = "", tools = [], answer = "fix: draft";
  const requests = [], asked = [];
  const model = { slug: "small", visibility: "list", use_responses_lite: true, shell_type: "x", tool_mode: "x", apply_patch_tool_type: "x", multi_agent_version: "x", experimental_supported_tools: ["x"], supports_search_tool: true };
  const { runs, failedSteps, draftMessage } = load("changes/git/extras.js", "runs,failedSteps,draftMessage", {
    appHome: () => root,
    oid,
    mkdir,
    writeFile,
    unlink,
    rmdir,
    gh: async (args) => {
      requests.push(args);
      return args.includes("list") ? '[{"databaseId":123}]' : "failed step";
    },
    run: async (cmd, args, options) => {
      if (cmd === "mktemp") return run(cmd, args);
      if (cmd === "codex") {
        asked.push(args);
        const out = args[1] === "models" ? { models: [model] } : args[0] === "mcp" ? [{ name: "my server" }] : [{ type: "additional_tools", tools }];
        return { code: 0, stdout: JSON.stringify(out), stderr: "" };
      }
      cli = args.join(" ");
      assert.ok(cli.includes("message.txt"));
      assert.ok(!cli.includes("fixture data"));
      sent = readFileSync(join(options.cwd, "message.txt"), "utf8");
      assert.ok(sent.includes("fixture data"));
      if (cli.includes("codex")) {
        const [entry] = JSON.parse(readFileSync(join(options.cwd, "models.json"), "utf8")).models;
        assert.equal(entry.shell_type, "disabled");
        assert.deepEqual(entry.experimental_supported_tools, []);
      }
      return { code: 0, stdout: answer };
    },
  });
  const result = await runs("example/project", "a".repeat(40));
  assert.equal(await failedSteps("example/project", result[0].databaseId), "failed step");
  assert.ok(requests[1].includes("--log-failed"));
  assert.equal(await draftMessage("fixture data", "codex"), "fix: draft");
  assert.match(cli, /read-only/);
  assert.match(cli, /--disable shell_tool/);
  assert.match(cli, /mcp_servers=\{"my server"=\{enabled=false\}\}/);
  assert.equal(asked.length, 3);
  // Neither a file nor a skill named in the diff is a mention, and the answer has the signs.
  answer = "fix: read \uff20types and \uff04HOME";
  assert.equal(await draftMessage("fixture data @/../secret $skill", "claude"), "fix: read @types and $HOME");
  assert.doesNotMatch(sent, /[@$]/);
  assert.match(cli, /--tools  --strict-mcp-config/);
  // A tool that is left stops Codex before it gets the diff.
  tools = [{ name: "shell" }];
  sent = "";
  await assert.rejects(draftMessage("fixture data", "codex"), /still have tools: shell/);
  assert.equal(sent, "");
  await rmdir(join(root, "data"));
});

test("linked checkout refreshes are suppressed when hidden, pinned or too close to a slow scan", async () => {
  let now = 1000,
    active = true;
  const { gitMethods } = load("changes/git/repository.js", "gitMethods", {
    Date: { now: () => now },
    appWindow: () => ({ active }),
    checking: () => false,
  });
  const pending = [];
  const cx = {
    spawn(fn) {
      pending.push(fn);
    },
    notify() {},
  };
  const v = {
    ...gitMethods,
    mode: "diff",
    context: "repo",
    contextKey: () => "repo",
    location: () => ({ cwd: "/repo" }),
    diffTab: () => null,
    path: "file",
    scope: "unstaged",
    async readRepository() {
      now += 2000;
    },
  };
  v.refresh(cx, true);
  await pending.shift()(cx);
  assert.equal(v.nextScan, 9000);
  v.refresh(cx, true);
  assert.equal(pending.length, 0);
  now = 10000;
  for (const scope of ["history", "review", "patch", "commit"]) {
    v.scope = scope;
    v.refresh(cx, true);
    assert.equal(pending.length, 0);
  }
  v.scope = "unstaged";
  active = false;
  v.refresh(cx, true);
  assert.equal(pending.length, 0);
  active = true;
  v.refresh(cx, true);
  assert.equal(pending.length, 1);
});

test("a cached graph skips log reads, and fresh pages use the pinned commit", async () => {
  let calls = 0;
  const head = "a".repeat(40);
  const { gitMethods } = load("changes/git/repository.js", "gitMethods", {
    readLog: async (_, count, skip, extra) => {
      calls++;
      assert.equal(extra[0], head);
      return [{ hash: head }];
    },
    readLogStats: async (_, hashes) => new Map(hashes.map((hash) => [hash, { files: 1, add: 2, del: 3 }])),
    readBehind: async () => 0,
    readRemoteHead: async () => null,
  });
  const tasks = [];
  const v = {
    ...gitMethods,
    root: "/repo",
    snapshot: { meta: { head } },
    hasHead: true,
    historyStamp: "one",
    isCurrent: () => true,
    settings: { limits: { commits_per_page: 50 } },
  };
  v.resetCommits();
  const cx = {
    spawn(fn) {
      tasks.push(fn);
    },
    notify() {},
  };
  v.loadCommits(cx);
  await tasks.shift()(cx);
  for (let i = 0; i < 100; i++) v.loadCommits(cx);
  assert.equal(calls, 1);
  assert.equal(tasks.length, 0);
  assert.deepEqual(v.commitStats.get(head), { files: 1, add: 2, del: 3 });
  v.historyStamp = "two";
  v.loadCommits(cx);
  assert.equal(tasks.length, 1);
});

test("working diff reuses parsed rows and stages a selected hunk through the guarded UI", async (t) => {
  const { root, path, original, write, git, shell, ok, snapshot } = fixture(t);
  const { diffRows, markWords, splitDiffRows } = await import("../changes/git/model.js");
  const { reviewMethods } = load("changes/views/review.js", "reviewMethods", { diffRows, markWords, splitDiffRows, applyHunk });
  const { diffMethods } = load("changes/views/diff.js", "diffMethods", {
    patchParts,
    patches,
    oid,
    isPicture: () => false,
    codeSize: () => 13,
  });
  const { gitMethods } = load("changes/git/repository.js", "gitMethods", { guard, setShared() {}, notify() {} });
  write(path, original.replace("line 8\n", "first\n").replace("line 170\n", "second\n"));
  const v = {
    ...gitMethods,
    ...diffMethods,
    ...reviewMethods,
    root,
    path,
    git,
    shell,
    context: "here",
    scope: "unstaged",
    diffToken: 0,
    rows: [],
    snapshot: await snapshot(),
    fullFile: () => false,
    contextKey: () => "here",
    isCurrent: () => true,
    settings: { limits: { diff_lines: 1500, line_length: 4000 } },
    diffFile: () => ({ unstaged: true }),
    refresh() {},
    failWrite(_, e) {
      throw e;
    },
  };
  const jobs = [];
  const cx = {
    spawn(fn) {
      jobs.push(fn);
    },
    notify() {},
    sleep: async () => {},
  };
  v.loadDiff(cx);
  await jobs.shift()(cx);
  assert.equal(v.patchDoc?.count, 2, v.note);
  const rows = v.rows;
  v.loadDiff(cx);
  await jobs.shift()(cx);
  assert.equal(v.rows, rows);
  v.hunkIndex = 1;
  v.stagePart(cx);
  await jobs.shift()(cx);
  assert.equal(ok("show", ":" + path), original.replace("line 170\n", "second\n"));
});

test("history pagination and branch diffs keep their original revisions", async (t) => {
  const { git, ok, path, write } = fixture(t);
  ok("switch", "-c", "feature");
  write(path, "first\n");
  ok("commit", "-am", "first");
  const first = await fileHistory(git, path, "HEAD", 1);
  assert.equal(first.more, true);
  const range = await comparison(git, "refs/heads/main", "refs/heads/feature", null);
  assert.ok(range.files[0].signature);
  write(path, "second\n");
  ok("commit", "-am", "second");
  assert.equal((await fileHistory(git, path, first.tip, 10)).steps[0].subject, "first");
  const raw = ok(...patches([range.from, range.tip], path));
  assert.match(raw, /\+first/);
  assert.doesNotMatch(raw, /\+second/);
});
