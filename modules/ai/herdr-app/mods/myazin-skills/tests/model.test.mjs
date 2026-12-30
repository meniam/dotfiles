import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { keys, say } from "../i18n.js";
import { cellOf, compareUrl, countsOf, match, move, rowsOf, updateStates, updateTask } from "../model.js";

const off = { want: false, state: "off", via: null };
const on = { want: true, state: "on", via: null };
const skill = (name, universal, meta = null) => ({ name, description: `Про ${name}`, path: `~/.agents/library/skills/${name}`, meta, targets: { universal, claude: off } });
const data = {
  skills: [skill("tg", on, { ref: "a", from: [] }), skill("sql", off), skill("glavred", on, { ref: "", from: [{ ref: "b" }, { ref: "c" }] })],
  foreign: [{ target: "pi", name: "old", path: "~/.pi/old", description: "" }], plugins: [], dupes: [], trash: [],
  targets: [{ id: "universal" }, { id: "pi" }],
  updates: { sources: [{ skill: "tg", ref: "gone-ref", state: "changed" }, { skill: "glavred", ref: "b", state: "same" }, { skill: "glavred", ref: "c", state: "changed" }] },
};

test("library groups by on and off, filters and searches", () => {
  assert.deepEqual(rowsOf(data, { view: "library" }).map((r) => r.title ?? r.name), ["On", "tg", "glavred", "Off", "sql"]);
  assert.deepEqual(rowsOf(data, { view: "library", filter: "updates" }).map((r) => r.title ?? r.name), ["On", "glavred"]);
  assert.deepEqual(rowsOf(data, { view: "outside" }).map((r) => r.title ?? r.name), ["target:pi", "old"]);
  assert.equal(match(data.skills, "ПРО sql").length, 1);
  assert.equal(countsOf(data).library, 3);
});

test("an update checked against an older commit no longer counts", () => {
  assert.deepEqual(updateStates(data.updates, data.skills), { glavred: "changed" });
});

test("cells name what is wrong", () => {
  assert.equal(cellOf(on), "on");
  assert.equal(cellOf({ want: true, state: "off" }), "missing");
  assert.equal(cellOf({ want: false, state: "on" }), "extra");
  assert.equal(cellOf({ want: false, state: "off", via: "universal" }), "via");
  assert.equal(cellOf({ want: false, state: "real", via: "universal" }), "real");
  assert.equal(cellOf(on, false), "none");
});

test("moving skips headings and stops at the ends", () => {
  const rows = rowsOf(data, { view: "library" });
  assert.equal(move(rows, null, 1), 1);
  assert.equal(move(rows, 2, 1), 4);
  assert.equal(move(rows, 4, 1), 4);
  assert.equal(move([], null, 1), null);
});

test("GitHub links and the agent's task", () => {
  assert.equal(compareUrl({ url: "https://github.com/o/r/tree/main/x", ref: "abc" }), "https://github.com/o/r/compare/abc...HEAD");
  assert.equal(compareUrl({ url: "https://skills.sh/a", ref: "1" }), null);
  assert.match(updateTask(data.skills[0], [{ url: "https://github.com/o/r", path: "a", ref: "abc" }]), /path a, recorded commit abc/);
});

test("every text in the code has its Russian, and none is left over", () => {
  const code = fs.readFileSync(path.join(import.meta.dirname, "..", "main.js"), "utf8") + fs.readFileSync(path.join(import.meta.dirname, "..", "model.js"), "utf8");
  const used = new Set([...code.matchAll(/\bL\("((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]));
  const known = new Set(keys("ru"));
  assert.deepEqual([...used].filter((k) => !known.has(k)), []);
  assert.deepEqual([...known].filter((k) => !code.includes(`"${k}"`)), []);
  assert.equal(say("ru", "{0} places", 3), "3 места");
  assert.equal(say("ru", "{0} places", 11), "11 мест");
});
