import { test } from "node:test";
import assert from "node:assert/strict";
import { search, rowsOf, dayLabel, resumeArgv, spaceFor, terminalFor, move, firstPick, tildePath, inside, ago } from "../model.js";

const s = (agent, id, title, cwd, updated = 0, extra = {}) => ({ agent, id, title, cwd, updated, ...extra });
const list = [
  s("claude", "c1", "Fix login bug", "/w/app"),
  s("codex", "x1", "Найти архиваторы", "/w/brain"),
  s("pi", "p1", "Обновить версию Pi", "/w/app/sub"),
];

test("search: every word in the title, folder or agent; filters by agent and folder", () => {
  assert.deepEqual(search(list, "").map((x) => x.id), ["c1", "x1", "p1"]);
  assert.deepEqual(search(list, "login APP").map((x) => x.id), ["c1"]);
  assert.deepEqual(search(list, "архив").map((x) => x.id), ["x1"]);
  assert.deepEqual(search(list, "codex").map((x) => x.id), ["x1"]);
  assert.deepEqual(search(list, "", "pi").map((x) => x.id), ["p1"]);
  assert.deepEqual(search(list, "", "here", "/w/app").map((x) => x.id), ["c1", "p1"]);
  assert.deepEqual(search(list, "", "here", null), []);
});

test("inside and tildePath don't take a sibling folder for a child", () => {
  assert.equal(inside("/w/app2", "/w/app"), false);
  assert.equal(inside("/w/app/x", "/w/app/"), true);
  assert.equal(tildePath("/Users/me/p", "/Users/me"), "~/p");
  assert.equal(tildePath("/Users/meme", "/Users/me"), "/Users/meme");
});

test("rowsOf puts a counted day heading before each day's sessions", () => {
  const now = new Date(2026, 11, 15, 12).getTime();
  const day = 86400000;
  const rows = rowsOf([s("claude", "a", "a", "/", now - 1000), s("claude", "b", "b", "/", now - 3600e3), s("pi", "c", "c", "/", now - day), s("pi", "d", "d", "/", now - 40 * day)], now);
  assert.deepEqual(rows.filter((r) => r.kind === "head").map((r) => [r.title, r.count]), [["Today", 2], ["Yesterday", 1], ["Earlier", 1]]);
  assert.equal(dayLabel(now - 3 * day, now), "This week");
  assert.equal(dayLabel(now - 10 * day, now), "This month");
  assert.equal(firstPick(rows), 1);
  assert.equal(move(rows, 2, 1), 4);
  assert.equal(move(rows, 4, -1), 2);
  assert.equal(move(rows, 1, -1), 1);
  assert.equal(move(rows, 1, 50), 6);
});

test("resumeArgv: each agent's own way, after the launch command", () => {
  const launch = { claude: ["claude", "--dangerously-skip-permissions"], codex: ["codex", "--yolo"], pi: ["pi"] };
  assert.deepEqual(resumeArgv(s("claude", "c1"), launch), ["claude", "--dangerously-skip-permissions", "--resume", "c1"]);
  assert.deepEqual(resumeArgv(s("codex", "x1"), launch), ["codex", "resume", "x1", "--yolo"]);
  assert.deepEqual(resumeArgv(s("pi", "p1"), launch), ["pi", "--session", "p1"]);
  assert.deepEqual(resumeArgv(s("pi", "p1"), {}), ["pi", "--session", "p1"]);
  assert.equal(resumeArgv(s("qwen", "q")), null);
});

test("spaceFor picks the closest local space holding the folder", () => {
  const spaces = [{ id: "a", folder: "/w" }, { id: "b", folder: "/w/app" }, { id: "r", folder: "/w/app/sub", machine: "vps" }];
  assert.equal(spaceFor(spaces, "/w/app/sub").id, "b");
  assert.equal(spaceFor(spaces, "/w/brain").id, "a");
  assert.equal(spaceFor(spaces, "/x"), null);
});

test("terminalFor finds the shell among the process's parents", () => {
  const terms = [{ address: "t1", pid: 10 }, { address: "t2", pid: 20, state: "finished" }, { address: "t3", pid: 30 }];
  assert.equal(terminalFor(terms, { pid: 99, chain: [99, 30, 1] }), "t3");
  assert.equal(terminalFor(terms, { pid: 99, chain: [99, 20] }), null);
  assert.equal(terminalFor(terms, null), null);
});

test("ago is short", () => {
  assert.equal(ago(1000, 1000), "now");
  assert.equal(ago(0, 5), "");
  assert.equal(ago(1000, 1000 + 3 * 3600e3), "3h");
});
