import { test } from "node:test";
import assert from "node:assert/strict";
import { touch, ordered, cycle, active, load, MAX_RECENT, SESSION_MS } from "../actions/recent.js";

test("touch puts a tab first and keeps the list short", () => {
  assert.deepEqual(touch(["a", "b", "c"], "c"), ["c", "a", "b"]);
  const same = ["a", "b"];
  assert.equal(touch(same, "a"), same);
  const long = Array.from({ length: MAX_RECENT }, (_, i) => `t${i}`);
  assert.equal(touch(long, "new").length, MAX_RECENT);
});

test("ordered: current, then used, then never shown in bar order; closed tabs drop", () => {
  assert.deepEqual(ordered(["b", "gone", "a", "c"], ["a", "b", "c", "d", "e"], "c"), ["c", "b", "a", "d", "e"]);
});

test("one press toggles between the last two tabs", () => {
  let recent = ["a", "b", "c"];
  const first = cycle(null, recent, ["a", "b", "c"], "a", 1, 0);
  assert.equal(first.target, "b");
  recent = touch(recent, first.target); // the run ended on b
  const second = cycle(first.session, recent, ["a", "b", "c"], "b", 1, SESSION_MS + 1);
  assert.equal(second.target, "a");
});

test("quick presses go further back in the order the run started with", () => {
  const recent = ["a", "b", "c", "d"];
  let r = cycle(null, recent, ["a", "b", "c", "d"], "a", 1, 0);
  assert.equal(r.target, "b");
  r = cycle(r.session, recent, ["a", "b", "c", "d"], "b", 1, 500);
  assert.equal(r.target, "c");
  r = cycle(r.session, recent, ["a", "b", "c", "d"], "c", -1, 900);
  assert.equal(r.target, "b");
  assert.ok(active(r.session, 900 + SESSION_MS));
  assert.ok(!active(r.session, 901 + SESSION_MS));
});

test("the window between presses comes from the setting", () => {
  const r = cycle(null, ["a", "b", "c"], ["a", "b", "c"], "a", 1, 0, 300);
  assert.ok(active(r.session, 300));
  assert.ok(!active(r.session, 301));
  assert.equal(cycle(r.session, ["a", "b", "c"], ["a", "b", "c"], "b", 1, 301, 300).target, "a");
});

test("back from the start wraps to the least recent tab", () => {
  assert.equal(cycle(null, ["a", "b", "c"], ["a", "b", "c"], "a", -1, 0).target, "c");
});

test("a single tab has nothing to switch to", () => {
  assert.deepEqual(cycle(null, ["a"], ["a"], "a", 1, 0), { session: null, target: null });
});

test("load keeps distinct ids and survives junk", () => {
  assert.deepEqual(load('["a", "b", "a", 3, ""]'), ["a", "b"]);
  assert.deepEqual(load("{"), []);
  assert.deepEqual(load(null), []);
  assert.deepEqual(load('{"a":1}'), []);
});
