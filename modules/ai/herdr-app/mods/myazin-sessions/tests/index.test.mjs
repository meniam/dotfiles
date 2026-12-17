import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { claudeSession, codexSession, piSession, codexNames, cleanTitle, scanPrompts, promptsOf, request } from "../index.mjs";

const ends = (lines) => ({ head: lines.map((l) => JSON.stringify(l)), tail: lines.map((l) => JSON.stringify(l)) });

test("Claude: its own title first, then the AI one, then what was typed", () => {
  const user = { type: "user", sessionId: "c1", cwd: "/w", entrypoint: "cli", message: { role: "user", content: "Почини   вход\nв систему" } };
  assert.deepEqual(claudeSession("/p/c1.jsonl", ends([user])), { agent: "claude", id: "c1", title: "Почини вход в систему", cwd: "/w", first: "Почини вход в систему", started: null });
  assert.equal(claudeSession("/p/c1.jsonl", ends([user, { type: "ai-title", aiTitle: "Вход" }])).title, "Вход");
  assert.equal(claudeSession("/p/c1.jsonl", ends([user, { type: "ai-title", aiTitle: "Вход" }, { type: "custom-title", customTitle: "Мой" }])).title, "Мой");
});

test("Claude: claude -p runs, harness text and empty sessions are left out", () => {
  const sdk = { type: "user", sessionId: "c", cwd: "/w", entrypoint: "sdk-cli", message: { role: "user", content: "hi" } };
  assert.equal(claudeSession("/p/c.jsonl", ends([sdk])), null);
  const meta = { type: "user", sessionId: "c", cwd: "/w", message: { role: "user", content: "<command-name>/clear</command-name>" } };
  assert.equal(claudeSession("/p/c.jsonl", ends([meta])), null);
  assert.equal(claudeSession("/p/c.jsonl", ends([{ type: "file-history-snapshot" }])), null);
});

test("Codex: the thread's name, its first message, and no sub-agents", () => {
  const meta = { type: "session_meta", payload: { id: "x1", cwd: "/w", thread_source: "user", source: "cli" } };
  const msg = { type: "event_msg", payload: { type: "user_message", message: "Найди архиваторы" } };
  assert.equal(codexSession("f", ends([meta, msg]), new Map()).title, "Найди архиваторы");
  assert.equal(codexSession("f", ends([meta, msg]), codexNames('{"id":"x1","thread_name":"Архиваторы"}\n')).title, "Архиваторы");
  const sub = { type: "session_meta", payload: { ...meta.payload, thread_source: "subagent" } };
  assert.equal(codexSession("f", ends([sub, msg]), new Map()), null);
});

test("pi: its name or first message; sub-agents' runs are left out", () => {
  const head = { type: "session", id: "p1", cwd: "/w" };
  const msg = { type: "message", message: { role: "user", content: [{ type: "text", text: "Какая версия?" }] } };
  assert.equal(piSession("f", ends([head, msg])).title, "Какая версия?");
  assert.equal(piSession("f", ends([head, msg, { type: "session_info", name: "Версия" }])).title, "Версия");
  assert.equal(piSession("f", ends([head, msg, { type: "session_info", name: "general-purpose#07e25701" }])), null);
});

test("cleanTitle: one line, cut short", () => {
  assert.equal(cleanTitle("a\n\n b"), "a b");
  assert.equal(cleanTitle("   "), null);
  assert.equal(cleanTitle("x".repeat(300)).length, 160);
});

test("the whole run over a made-up home, newest first, cached the second time", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ms-home-"));
  const write = (p, lines, mtime) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    fs.utimesSync(p, mtime / 1000, mtime / 1000);
  };
  write(path.join(home, ".claude/projects/-w/c1.jsonl"), [{ type: "user", sessionId: "c1", cwd: "/w", message: { role: "user", content: "старое" } }], 1_000_000_000_000);
  write(path.join(home, ".codex/sessions/2026/12/15/rollout-x-01a27150-0e3f-75c3-a19a-e2ba17c96dc0.jsonl"), [{ type: "session_meta", payload: { id: "x1", cwd: "/w", thread_source: "user" } }, { type: "event_msg", payload: { type: "user_message", message: "новое" } }], 1_700_000_000_000);
  write(path.join(home, ".pi/agent/sessions/--w--/t_p1.jsonl"), [{ type: "session", id: "p1", cwd: "/w" }, { type: "message", message: { role: "user", content: [{ type: "text", text: "среднее" }] } }], 1_500_000_000_000);
  const script = new URL("../index.mjs", import.meta.url).pathname;
  const cache = path.join(home, "cache");
  const run = () => JSON.parse(execFileSync("node", [script, "--home", home, "--cache", cache], { encoding: "utf8" }));
  const first = run();
  assert.deepEqual(first.sessions.map((s) => s.id), ["x1", "p1", "c1"]);
  assert.equal(first.total, 3);
  assert.ok(fs.existsSync(path.join(cache, "index.json")));
  assert.deepEqual(run().sessions.map((s) => s.title), ["новое", "среднее", "старое"]);
  fs.rmSync(home, { recursive: true, force: true });
});

test("Codex: a newer file's user message, without the harness's or an attachment's preamble", () => {
  const meta = { type: "session_meta", payload: { id: "x2", cwd: "/w", thread_source: "user" } };
  const agents = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\n..." }] } };
  const msg = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# Files mentioned by the user:\n\n## a.png: /tmp/a.png\n\n## My request:\nЧто на картинке?" }] } };
  assert.equal(codexSession("f", ends([meta, agents, msg]), new Map()).title, "Что на картинке?");
  assert.equal(request("просто текст"), "просто текст");
});

test("scanPrompts counts the typed prompts, the last one and the days, and continues a grown file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-scan-"));
  const file = path.join(dir, "c.jsonl");
  const u = (text, ts) => JSON.stringify({ type: "user", timestamp: ts, message: { role: "user", content: text } });
  const tool = JSON.stringify({ type: "user", timestamp: "2026-12-02T10:00:00Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "big" }] } });
  fs.writeFileSync(file, [u("первый", "2026-12-01T10:00:00Z"), tool, u("<task-notification>x</task-notification>", "2026-12-02T10:00:00Z")].join("\n") + "\n");
  const one = scanPrompts(file, "claude", fs.statSync(file).size);
  assert.deepEqual(promptsOf(one), { prompts: 1, last: "первый", days: ["2026-12-01"] });
  fs.appendFileSync(file, u("второй", "2026-12-05T10:00:00Z") + "\n");
  const two = scanPrompts(file, "claude", fs.statSync(file).size, one);
  assert.deepEqual(promptsOf(two), { prompts: 2, last: "второй", days: ["2026-12-01", "2026-12-05"] });
  // Older Codex: the event and the message are one prompt.
  const cx = path.join(dir, "x.jsonl");
  fs.writeFileSync(cx, [
    JSON.stringify({ type: "event_msg", timestamp: "2026-12-01T10:00:00Z", payload: { type: "user_message", message: "привет" } }),
    JSON.stringify({ type: "response_item", timestamp: "2026-12-01T10:00:00Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "привет" }] } }),
  ].join("\n") + "\n");
  assert.equal(promptsOf(scanPrompts(cx, "codex", fs.statSync(cx).size)).prompts, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
