import { test } from "node:test";
import assert from "node:assert/strict";
import { agentKind, shapeTree, blockIds, firstLeaf, leaves, copyWeights, resumeArgv, launchArgv, loadClosed, pushClosed, describe } from "../actions/closed.js";

// The layout document's tree for a tab split right, its left half split down.
const doc = () => ({
  type: "row", id: "tb1",
  children: [
    { type: "column", id: "s1", size: { weight: 0.7 }, children: [
      { type: "block", id: "pA", content: { terminal: "t1" } },
      { type: "block", id: "pB", content: { mod: "myazin-files", props: { file: "x" } } },
    ] },
    { type: "block", id: "pC", size: { weight: 0.3 }, content: { terminal: "t2" } },
  ],
});
const leaf = (pane, terminal) => ({ cwd: `/w/${pane}`, terminal });

test("shapeTree keeps splits, weights, mods and terminals", () => {
  assert.deepEqual(shapeTree(doc(), leaf), {
    split: "right",
    children: [
      { split: "down", weight: 0.7, children: [{ cwd: "/w/pA", terminal: "t1" }, { mod: "myazin-files", props: { file: "x" } }] },
      { cwd: "/w/pC", terminal: "t2", weight: 0.3 },
    ],
  });
});

test("shapeTree folds a container with one child and drops what leaf drops", () => {
  const tree = { type: "row", children: [{ type: "block", id: "p1", content: { terminal: "t1" } }, { type: "block", id: "p2", content: { terminal: "t2" } }] };
  assert.deepEqual(shapeTree(tree, (p) => (p === "p2" ? null : { cwd: p })), { cwd: "p1" });
  assert.equal(shapeTree({ type: "row", children: [] }, leaf), null);
});

test("blockIds, firstLeaf and leaves walk in order", () => {
  assert.deepEqual(blockIds(doc()), ["pA", "pB", "pC"]);
  const shape = shapeTree(doc(), leaf);
  assert.equal(firstLeaf(shape).cwd, "/w/pA");
  assert.equal(leaves(shape).length, 3);
});

test("copyWeights writes the saved sizes onto a new tree of the same shape", () => {
  const saved = shapeTree(doc(), leaf);
  const fresh = doc();
  fresh.children[0].size = { weight: 0.5 };
  fresh.children[1].size = { weight: 0.5 };
  assert.equal(copyWeights(fresh, saved), true);
  assert.equal(fresh.children[0].size.weight, 0.7);
  assert.equal(fresh.children[1].size.weight, 0.3);
  assert.equal(copyWeights(fresh, saved), false);
});

test("copyWeights leaves a tree of another shape alone", () => {
  const saved = shapeTree(doc(), leaf);
  const other = { type: "column", children: [{ type: "block", id: "a", size: { weight: 0.5 } }, { type: "block", id: "b", size: { weight: 0.5 } }] };
  assert.equal(copyWeights(other, saved), false);
  assert.equal(other.children[0].size.weight, 0.5);
});

test("agentKind reads the program's name", () => {
  assert.equal(agentKind(["/opt/homebrew/bin/codex"]), "codex");
  assert.equal(agentKind(["claude", "-c"]), "claude");
  assert.equal(agentKind(["pi", ""]), "pi");
  assert.equal(agentKind(["nvim"]), null);
  assert.equal(agentKind(undefined), null);
});

test("resumeArgv: Claude keeps its flags and swaps the session ones", () => {
  assert.deepEqual(resumeArgv(["claude", "--dangerously-skip-permissions"], "s1"), ["claude", "--dangerously-skip-permissions", "--resume", "s1"]);
  assert.deepEqual(resumeArgv(["claude", "--resume", "old", "--model", "opus"], "s1"), ["claude", "--model", "opus", "--resume", "s1"]);
  assert.deepEqual(resumeArgv(["claude", "-c", "--model=opus"], "s1"), ["claude", "--model=opus", "--resume", "s1"]);
  assert.deepEqual(resumeArgv(["claude", "-r", "--verbose"], "s1"), ["claude", "--verbose", "--resume", "s1"]);
});

test("resumeArgv: Codex resumes by id, pi opens the session", () => {
  assert.deepEqual(resumeArgv(["codex", "--yolo"], "u1"), ["codex", "resume", "u1", "--yolo"]);
  assert.deepEqual(resumeArgv(["codex", "resume", "01a27150-0e3f-75c3-a19a-e2ba17c96dc0", "-m", "o3"], "u2"), ["codex", "resume", "u2", "-m", "o3"]);
  assert.deepEqual(resumeArgv(["pi", "", "--session", "old", "--model", "x"], "p1"), ["pi", "--model", "x", "--session", "p1"]);
});

test("resumeArgv without a session starts the program as it was", () => {
  assert.deepEqual(resumeArgv(["pi", ""], null), ["pi"]);
  assert.deepEqual(resumeArgv(["claude", "--resume", "old"], null), ["claude", "--resume", "old"]);
  assert.deepEqual(resumeArgv([], "s"), []);
});

test("launchArgv: a shell in the folder, the program first when there is one", () => {
  assert.deepEqual(launchArgv({ cwd: "/w", shell: "/bin/zsh" }), ["/bin/zsh", "-lc", 'cd -- "$1" 2>/dev/null; exec "$0" -l', "/bin/zsh", "/w"]);
  const argv = launchArgv({ cwd: "/w", run: ["claude", "--resume", "s1"] });
  assert.equal(argv[0], "/bin/zsh");
  assert.deepEqual(argv.slice(3), ["/bin/zsh", "/w", "claude", "--resume", "s1"]);
});

test("pushClosed puts the newest first, once, and keeps the limit", () => {
  const e = (id) => ({ id, root: { cwd: "/" } });
  let list = [];
  for (let i = 0; i < 12; i++) list = pushClosed(list, e(`t${i}`));
  assert.equal(list.length, 10);
  assert.equal(list[0].id, "t11");
  assert.deepEqual(pushClosed([e("a"), e("b")], e("b")).map((x) => x.id), ["b", "a"]);
  assert.equal(pushClosed(list, e("x"), 3).length, 3);
});

test("loadClosed drops what isn't a closed tab", () => {
  assert.deepEqual(loadClosed("nope"), []);
  assert.deepEqual(loadClosed(null), []);
  assert.equal(loadClosed(JSON.stringify([{ id: "a", root: {} }, { id: 1 }, null])).length, 1);
});

test("describe names the programs once", () => {
  assert.equal(describe({ root: { split: "right", children: [{ program: "Claude Code" }, { program: "zsh" }, { program: "zsh" }, { mod: "myazin-files" }] } }), "Claude Code · zsh · myazin-files");
});
