// The usage model and the collector, on made-up files: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as M from "../model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOUR = 3600e3;
const NOW = Date.UTC(2026, 11, 13, 12, 0); // 15:00 in Moscow
const run = (days, extra = {}) => ({ at: NOW, today: "2026-12-13", offset: 180, days, hours: {}, sessions: [], limits: [], balances: [], ...extra });

test("a day row only grows, so deleted transcripts keep their days", () => {
  const h = M.emptyHistory();
  M.mergeRun(h, "", run({ "2026-12-01|claude|anthropic|opus|/p": [10, 5, 0, 0, 1, 2, 2, 0] }), NOW);
  M.mergeRun(h, "", run({ "2026-12-01|claude|anthropic|opus|/p": [4, 1, 0, 0, 0.2, 1, 1, 0] }), NOW);
  M.mergeRun(h, "", run({}), NOW);
  assert.deepEqual(h.machines[""].days["2026-12-01|claude|anthropic|opus|/p"], [10, 5, 0, 0, 1, 2, 2, 0]);
});

test("ranges count their own days and compare with the span before", () => {
  const h = M.emptyHistory();
  M.mergeRun(h, "", run({
    "2026-12-13|codex|openai|gpt|/a": [100, 0, 0, 0, 0, 1, 0, 100],
    "2026-12-07|codex|openai|gpt|/a": [50, 0, 0, 0, 0, 1, 0, 50],
    "2026-12-06|pi|deepseek|ds|/b": [30, 0, 0, 0, 0.5, 1, 1, 0],
  }), NOW);
  const week = M.select(h, { range: "7d", now: NOW });
  assert.equal(week.total.tokens, 150);
  assert.equal(week.prev.tokens, 30);
  assert.equal(week.bars.length, 7);
  assert.equal(week.total.unpriced, 150);
  const only = M.select(h, { range: "30d", project: "/b", now: NOW });
  assert.equal(only.total.tokens, 30);
  assert.equal(only.total.cost, 0.5);
});

test("project names grow parents until they differ", () => {
  const n = M.projectNames(["/u/www/4p/stat", "/u/Projects/4p/stat", "/x/catalog", ""]);
  assert.equal(n.get("/u/www/4p/stat"), "www/4p/stat");
  assert.equal(n.get("/x/catalog"), "catalog");
  assert.equal(n.get(""), "(no folder)");
});

test("a forecast counts at least a day of a week", () => {
  const w = { id: "week", length: 168 * HOUR, pct: 8, resets: NOW + 167 * HOUR, at: NOW };
  const f = M.forecast(w, NOW);
  assert.equal(f.kind, "ok");
  assert.ok(Math.abs(f.projected - (8 + (8 / 24) * 167)) < 0.01);
  const fast = M.forecast({ ...w, pct: 40, resets: NOW + 130 * HOUR }, NOW);
  assert.equal(fast.kind, "over");
  assert.ok(fast.runsOut > NOW && fast.runsOut < fast.resets);
  assert.equal(M.forecast({ ...w, resets: NOW - 1 }, NOW).kind, "waiting");
  assert.equal(M.forecast({ ...w, pct: 100 }, NOW).kind, "exhausted");
  assert.equal(M.forecast({ id: "5h", length: 5 * HOUR, pct: 0, resets: null }, NOW).kind, "idle");
});

test("a surge shows up from the readings", () => {
  // Slow over the week so far (on pace for about 50%), then 20 points in half an hour.
  const w = { id: "week", length: 168 * HOUR, pct: 30, resets: NOW + 68 * HOUR, at: NOW };
  assert.equal(M.forecast(w, NOW).kind, "ok");
  const samples = [[NOW - 30 * 60e3, 10, w.resets], [NOW, 30, w.resets]];
  const f = M.forecast(w, NOW, samples);
  assert.equal(f.kind, "over");
  assert.ok(f.surge);
});

test("numbers read as people write them", () => {
  assert.equal(M.group(35273), "35,273");
  assert.equal(M.fmtTokens(8_100_000_000), "8.1B");
  assert.equal(M.fmtCost(1234.5), "$1,235");
  assert.equal(M.fmtCost(null), "no price");
  assert.equal(M.fmtSpan(1103 * 24 * HOUR), "3 years");
  assert.equal(M.fmtWhen(NOW + 2 * HOUR, NOW, 180), "17:00");
});

test("the collector reads each agent's files once and then only what was appended", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-home-"));
  const write = (rel, lines) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return file;
  };
  const ts = new Date(NOW).toISOString();
  const reply = (id, out) => ({ type: "assistant", timestamp: ts, cwd: "/w/app", sessionId: "s1", requestId: `r${id}`, message: { id: `m${id}`, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } } });
  const claude = write(".claude/projects/-w-app/s1.jsonl", [reply(1, 5), reply(1, 5), reply(2, 7)]);
  // A forked transcript repeats reply 1: counted once.
  write(".claude/projects/-w-app/s2.jsonl", [reply(1, 5)]);
  write(".pi/agent/sessions/--w-app--/x.jsonl", [
    { type: "session", id: "p1", cwd: "/w/app" },
    { type: "message", message: { role: "assistant", provider: "deepseek", model: "deepseek-flash", timestamp: NOW, usage: { input: 50, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } } },
  ]);
  write(".codex/sessions/2026/12/13/rollout-a.jsonl", [
    { timestamp: ts, type: "session_meta", payload: { id: "c1", cwd: "/w/app", model_provider: "openai", source: "cli" } },
    { timestamp: ts, type: "token_usage_record", payload: { model: "gpt-x", usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 20 } } },
    { timestamp: ts, type: "event_msg", payload: { type: "token_count", info: {}, rate_limits: { limit_id: "codex", primary: { used_percent: 12, window_minutes: 10080, resets_at: NOW / 1000 + 86400 } } } },
  ]);
  write(".qwen/usage/token-usage-2026-12.jsonl", [{ timestamp: ts, sessionId: "q1", model: "qwen4-max", inputTokens: 40, outputTokens: 4, cachedTokens: 10, thoughtsTokens: 1 }]);
  const cache = path.join(home, "cache");
  const collect = () => JSON.parse(execFileSync(process.execPath, [path.join(HERE, "..", "collect.mjs"), "--cache", cache, "--tz", "Europe/Moscow"], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", QWEN_HOME: "", PI_CODING_AGENT_DIR: "" }, encoding: "utf8" }));
  const first = collect();
  const sum = (o, agent) => Object.entries(o.days).filter(([k]) => k.split("|")[1] === agent).reduce((a, [, r]) => a + M.tokensOf(r), 0);
  assert.equal(sum(first, "claude"), 115 + 117);
  assert.equal(sum(first, "pi"), 55);
  assert.equal(sum(first, "codex"), 1020);
  // Qwen's output already holds the thoughts.
  assert.equal(sum(first, "qwen"), 44);
  assert.equal(first.limits.find((l) => l.provider === "openai").windows[0].pct, 12);
  write(path.relative(home, claude), [reply(3, 1)]);
  const second = collect();
  assert.equal(second.read, 1);
  assert.equal(sum(second, "claude"), 115 + 117 + 111);
  fs.rmSync(home, { recursive: true, force: true });
});

test("a broken history is not a fresh one, and bad parts are dropped", () => {
  assert.equal(M.parseHistory("{oops"), null);
  const h = M.parseHistory(JSON.stringify({ v: 2, machines: { "": null, vps: { days: { a: [1, 2], b: [1, 1, 1, 1, 0, 1, 0, 0] }, sessions: [null] } } }));
  assert.deepEqual(Object.keys(h.machines), ["vps"]);
  assert.deepEqual(Object.keys(h.machines.vps.days), ["b"]);
  assert.equal(M.parseHistory(JSON.stringify({ v: 1, machines: {} })).v, 2);
  assert.doesNotThrow(() => M.select(h, { range: "7d", now: NOW }));
});

test("a forecast measures the rate at the reading, not now", () => {
  const w = { id: "5h", length: 5 * HOUR, pct: 60, resets: NOW + 2 * HOUR, at: NOW - 2 * HOUR };
  const f = M.forecast(w, NOW);
  // Read one hour into the window at 60%: it runs out 40 minutes after the reading.
  assert.equal(f.kind, "over");
  assert.equal(f.runsOut, NOW);
  assert.equal(M.forecast({ id: "x", length: 0, pct: 100, resets: null }, NOW).kind, "exhausted");
});

// ---------------------------------------------------------------- the collector on edge cases

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-edge-"));
  const file = (rel) => path.join(home, rel);
  const write = (rel, lines, append = true) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    const text = lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n";
    if (append) fs.appendFileSync(file(rel), text);
    else fs.writeFileSync(file(rel), text);
  };
  const collect = (extra = []) =>
    JSON.parse(execFileSync(process.execPath, [path.join(HERE, "..", "collect.mjs"), "--cache", file("cache"), "--tz", "Europe/Moscow", ...extra], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", QWEN_HOME: "", PI_CODING_AGENT_DIR: "", XDG_CACHE_HOME: "" }, encoding: "utf8" }));
  const sum = (o, agent, i = null) => Object.entries(o.days).filter(([k]) => k.split("|")[1] === agent).reduce((a, [, r]) => a + (i === null ? M.tokensOf(r) : r[i]), 0);
  return { home, file, write, collect, sum, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}
const ts = new Date(NOW).toISOString();
const claudeReply = (id, out, extra = {}) => ({ type: "assistant", timestamp: ts, cwd: "/w", sessionId: "s", requestId: `r${id}`, message: { id: `m${id}`, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }, ...extra });

test("a streamed Claude reply counts its last block, across reads too", () => {
  const b = sandbox();
  b.write(".claude/projects/w/s.jsonl", [claudeReply(1, 4)]);
  assert.equal(b.sum(b.collect(), "claude", 1), 4);
  b.write(".claude/projects/w/s.jsonl", [claudeReply(1, 220)]);
  const out = b.collect();
  assert.equal(b.sum(out, "claude", 1), 220);
  assert.equal(b.sum(out, "claude", 5), 1);
  b.done();
});

test("Codex counts records even after a running total came first", () => {
  const b = sandbox();
  b.write(".codex/sessions/a.jsonl", [
    { timestamp: ts, type: "session_meta", payload: { id: "c", cwd: "/w" } },
    { timestamp: ts, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 } } } },
    { timestamp: ts, type: "token_usage_record", payload: { model: "gpt-x", usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 } } },
  ]);
  assert.equal(b.sum(b.collect(), "codex"), 100);
  b.done();
});

test("Pi entries copied into another session count once", () => {
  const b = sandbox();
  const entry = { type: "message", id: "e1", message: { role: "assistant", provider: "deepseek", model: "ds", timestamp: NOW, usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } } };
  b.write(".pi/agent/sessions/a/1.jsonl", [entry]);
  b.write(".pi/agent/sessions/a/2.jsonl", [entry]);
  assert.equal(b.sum(b.collect(), "pi"), 11);
  b.done();
});

test("a broken line is skipped, a rewritten file is read again, a deleted one keeps its share", () => {
  const b = sandbox();
  const entry = (out) => ({ type: "message", id: `e${out}`, message: { role: "assistant", provider: "deepseek", model: "ds", timestamp: NOW, usage: { input: 0, output: out, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } });
  b.write(".pi/agent/sessions/a/1.jsonl", [entry(10), "null", '{"usage":', entry(5)]);
  let out = b.collect();
  assert.equal(b.sum(out, "pi"), 15);
  assert.ok(out.problems.some((p) => p.includes("unreadable")));
  assert.equal(b.sum(b.collect(), "pi"), 15);
  // The same length, another value, a later mtime: read again from the start.
  b.write(".pi/agent/sessions/a/1.jsonl", [entry(90), "null", '{"usage":', entry(5)].map((l) => l), false);
  fs.utimesSync(b.file(".pi/agent/sessions/a/1.jsonl"), new Date(), new Date(Date.now() + 5000));
  assert.equal(b.sum(b.collect(), "pi"), 95);
  fs.rmSync(b.file(".pi/agent/sessions/a/1.jsonl"));
  b.write(".pi/agent/sessions/a/2.jsonl", [entry(20)]);
  assert.equal(b.sum(b.collect(), "pi"), 115);
  b.done();
});

test("a character split by the 4 MiB read is decoded whole", () => {
  const b = sandbox();
  const pad = "x".repeat((4 << 20) - 60);
  const entry = { type: "message", id: "e", message: { role: "assistant", provider: "deepseek", model: "ds€", timestamp: NOW, usage: { input: 7, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } };
  b.write(".pi/agent/sessions/a/1.jsonl", [JSON.stringify({ type: "custom", pad }), entry]);
  const out = b.collect();
  assert.equal(b.sum(out, "pi"), 7);
  assert.ok(Object.keys(out.days).some((k) => k.includes("ds€")));
  b.done();
});

test("an API error never carries the key", () => {
  const b = sandbox();
  const out = JSON.parse(execFileSync(process.execPath, [path.join(HERE, "..", "collect.mjs"), "--cache", b.file("cache"), "--agents", "none", "--online", "deepseek"], { env: { ...process.env, HOME: b.home, DEEPSEEK_API_KEY: "TEST_ONLY\nBAD", SHELL: "/bin/false" }, encoding: "utf8" }));
  assert.ok(!JSON.stringify(out).includes("TEST_ONLY"));
  b.done();
});

test("limits pick the newest reading per window and keep their machine", () => {
  const h = M.emptyHistory();
  const limit = (at, pct) => ({ provider: "openai", source: "codex", at, windows: [{ id: "week", length: 168 * HOUR, pct, resets: NOW + 24 * HOUR }] });
  M.mergeRun(h, "", run({}, { limits: [limit(NOW - HOUR, 10)], balances: [{ provider: "deepseek", at: NOW, balance: { amount: 5, currency: "CNY", available: true } }] }), NOW);
  M.mergeRun(h, "vps", run({}, { limits: [limit(NOW, 20)] }), NOW);
  const { providers, balances } = M.limitsOf(h);
  const [, windows] = providers.find(([p]) => p === "openai");
  assert.equal(windows[0].pct, 20);
  assert.equal(windows[0].machine, "vps");
  assert.ok(h.samples[M.sampleKey("vps", "openai", windows[0])]);
  assert.equal(M.balanceForecast(h, "deepseek", 5, NOW, "", balances[0].balance.currency).days, null);
});

test("accounts of one provider stay apart, and one account on two machines counts once", () => {
  const h = M.emptyHistory();
  const limit = (id, at, pct) => ({ provider: "anthropic", source: "claude", at, account: { id, label: `${id}@example.com` }, windows: [{ id: "week", length: 168 * HOUR, pct, resets: NOW + 24 * HOUR }] });
  M.mergeRun(h, "", run({}, { limits: [limit("home", NOW - HOUR, 90), limit("work", NOW - 2 * HOUR, 10)], balances: [{ provider: "deepseek", at: NOW, account: { id: "work", label: "work" }, balance: { amount: 5, currency: "USD", available: true } }, { provider: "deepseek", at: NOW, balance: { amount: 7, currency: "USD", available: true } }] }), NOW);
  M.mergeRun(h, "vps", run({}, { limits: [limit("work", NOW, 20)] }), NOW);
  const { providers, balances } = M.limitsOf(h);
  const byAccount = Object.fromEntries(providers.map(([p, ws]) => [`${p}@${ws[0].account.id}`, ws[0]]));
  assert.equal(providers.length, 2);
  assert.equal(byAccount["anthropic@home"].pct, 90);
  assert.equal(byAccount["anthropic@work"].pct, 20);
  assert.equal(byAccount["anthropic@work"].machine, "vps");
  assert.equal(balances.length, 2);
  assert.ok(h.samples[M.sampleKey("", "anthropic", { id: "week" }, "home")]);
  assert.ok(h.samples[M.sampleKey("vps", "anthropic", { id: "week" }, "work")]);
});
