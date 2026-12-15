#!/usr/bin/env node
// index.mjs: the agent sessions on this computer, for Myazin's Sessions. Node 26, no
// dependencies. Prints one JSON object: { sessions: [...], total, took }, newest first.
//
// Claude Code: ~/.claude/projects/<folder>/<id>.jsonl, the title it set (custom-title, else
//   ai-title) or the first thing typed; `claude -p` runs (entrypoint sdk-*) are left out.
// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl, the title from session_index.jsonl
//   or the first message; sub-agents' threads are left out.
// pi: ~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl, its session_info name or the first
//   message; sub-agents ("general-purpose#07e25701") are left out.
//
// Only a file's start and end are read (HEAD and TAIL bytes), and a file that kept its size
// and time is taken from the cache (--cache DIR). A running session says so (`live`): Claude
// from ~/.claude/sessions/<pid>.json; Codex and pi as the newest file for the folder the
// process runs in, written since it started. `live.chain` is the process and its parents, so
// the mod finds the terminal by its shell's pid.
//
//   node index.mjs [--cache DIR] [--limit 500] [--home DIR]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = 1;
const HEAD = 64 * 1024;
const TAIL = 256 * 1024;
const TITLE_MAX = 160;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
const HOME = arg("home", os.homedir());

/** The first `HEAD` and last `TAIL` bytes of a file, as whole lines. */
export function readEnds(file, size) {
  const fd = fs.openSync(file, "r");
  try {
    const read = (from, length) => {
      const buf = Buffer.alloc(length);
      const n = fs.readSync(fd, buf, 0, length, from);
      return buf.subarray(0, n).toString("utf8");
    };
    if (size <= HEAD + TAIL) {
      const all = read(0, size).split("\n");
      return { head: all, tail: all };
    }
    const head = read(0, HEAD).split("\n");
    head.pop(); // Cut mid-line.
    const tail = read(size - TAIL, TAIL).split("\n");
    tail.shift();
    return { head, tail };
  } finally {
    fs.closeSync(fd);
  }
}

const parse = (line) => {
  if (!line || line[0] !== "{") return null;
  try { return JSON.parse(line); } catch { return null; }
};

/** One line of what was typed: no markup Claude wraps commands in, single spaces, cut short. */
export function cleanTitle(text) {
  if (typeof text !== "string") return null;
  const one = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!one) return null;
  return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1).trimEnd()}…` : one;
}

// What a person typed, not what tools or the harness put in their place.
const typed = (text) => typeof text === "string" && !/^\s*<(command-|local-command|system-reminder|bash-)/.test(text) && !/^\s*Caveat:/.test(text);

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (p?.type === "text" || p?.type === "input_text" ? p.text : "")).join(" ");
  return "";
}

// ── Claude Code ──────────────────────────────────────────────────────────────

export function claudeSession(file, ends) {
  let cwd = null, first = null, sdk = false, sidechain = false, id = path.basename(file, ".jsonl");
  for (const line of ends.head) {
    const e = parse(line);
    if (!e) continue;
    if (e.sessionId) id = e.sessionId;
    if (!cwd && e.cwd) cwd = e.cwd;
    if (e.entrypoint?.startsWith("sdk")) sdk = true;
    if (e.type === "user" && e.isSidechain) sidechain = true;
    if (!first && e.type === "user" && !e.isMeta && e.message?.role === "user") {
      const text = textOf(e.message.content);
      if (typed(text)) first = cleanTitle(text);
    }
  }
  if (sdk || sidechain || !cwd) return null;
  let custom = null, ai = null;
  for (const line of ends.tail) {
    if (!line.includes('-title"')) continue;
    const e = parse(line);
    if (e?.type === "custom-title" && e.customTitle) custom = e.customTitle;
    else if (e?.type === "ai-title" && e.aiTitle) ai = e.aiTitle;
  }
  if (!custom && !ai) {
    for (const line of ends.head) {
      if (!line.includes('-title"')) continue;
      const e = parse(line);
      if (e?.type === "custom-title" && e.customTitle) custom = e.customTitle;
      else if (e?.type === "ai-title" && e.aiTitle) ai = e.aiTitle;
    }
  }
  const title = cleanTitle(custom) ?? cleanTitle(ai) ?? first;
  if (!title) return null; // Opened and left without a word: nothing to come back to.
  return { agent: "claude", id, title, cwd };
}

// ── Codex ────────────────────────────────────────────────────────────────────

export function codexSession(file, ends, names) {
  const meta = parse(ends.head[0]);
  if (meta?.type !== "session_meta") return null;
  const p = meta.payload ?? {};
  if (p.thread_source && p.thread_source !== "user") return null;
  if (p.source === "exec") return null;
  const id = p.id ?? p.session_id;
  if (!id || !p.cwd) return null;
  let first = null;
  for (const line of ends.head.slice(1)) {
    const e = parse(line);
    if (e?.type === "event_msg" && e.payload?.type === "user_message" && typed(e.payload.message)) {
      first = cleanTitle(e.payload.message);
      break;
    }
  }
  const title = cleanTitle(names.get(id)) ?? first;
  if (!title) return null;
  return { agent: "codex", id, title, cwd: p.cwd };
}

/** Codex's thread names: id → the newest name. */
export function codexNames(text) {
  const names = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const e = parse(line);
    if (e?.id && e.thread_name) names.set(e.id, e.thread_name);
  }
  return names;
}

// ── pi ───────────────────────────────────────────────────────────────────────

export function piSession(file, ends) {
  const head = parse(ends.head[0]);
  if (head?.type !== "session" || !head.id || !head.cwd) return null;
  let name = null, first = null;
  for (const line of [...ends.head, ...ends.tail]) {
    if (!line.includes('"session_info"')) continue;
    const e = parse(line);
    if (e?.type === "session_info" && e.name) name = e.name;
  }
  if (name && /#[0-9a-f]{6,}$/i.test(name)) return null; // A sub-agent's run.
  for (const line of ends.head) {
    const e = parse(line);
    if (e?.type === "message" && e.message?.role === "user") {
      const text = textOf(e.message.content);
      if (typed(text)) { first = cleanTitle(text); break; }
    }
  }
  const title = cleanTitle(name) ?? first;
  if (!title) return null;
  return { agent: "pi", id: head.id, title, cwd: head.cwd };
}

// ── Files ────────────────────────────────────────────────────────────────────

function listFiles() {
  const out = [];
  const dir = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }); } catch { return []; } };
  const claude = path.join(HOME, ".claude", "projects");
  for (const project of dir(claude)) {
    if (!project.isDirectory()) continue;
    for (const f of dir(path.join(claude, project.name))) {
      if (f.isFile() && f.name.endsWith(".jsonl")) out.push({ agent: "claude", file: path.join(claude, project.name, f.name) });
    }
  }
  const walk = (p, depth) => {
    for (const f of dir(p)) {
      const full = path.join(p, f.name);
      if (f.isDirectory() && depth > 0) walk(full, depth - 1);
      else if (f.isFile() && f.name.startsWith("rollout-") && f.name.endsWith(".jsonl")) out.push({ agent: "codex", file: full });
    }
  };
  walk(path.join(HOME, ".codex", "sessions"), 3);
  const pi = path.join(HOME, ".pi", "agent", "sessions");
  for (const project of dir(pi)) {
    if (!project.isDirectory()) continue;
    for (const f of dir(path.join(pi, project.name))) {
      if (f.isFile() && f.name.endsWith(".jsonl")) out.push({ agent: "pi", file: path.join(pi, project.name, f.name) });
    }
  }
  return out;
}

// ── Running sessions ─────────────────────────────────────────────────────────

function processes() {
  try {
    const text = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 << 20 });
    const list = [];
    for (const line of text.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/.exec(line);
      if (m) list.push({ pid: +m[1], ppid: +m[2], start: Date.parse(m[3]), command: m[4] });
    }
    return list;
  } catch {
    return [];
  }
}

const chainOf = (pid, parents) => {
  const chain = [];
  for (let p = pid; p > 1 && chain.length < 20; p = parents.get(p)) chain.push(p);
  return chain;
};

function cwdsOf(pids) {
  if (!pids.length) return new Map();
  try {
    const text = execFileSync("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { encoding: "utf8" });
    const cwds = new Map();
    let pid = null;
    for (const line of text.split("\n")) {
      if (line[0] === "p") pid = +line.slice(1);
      else if (line[0] === "n" && pid) cwds.set(pid, line.slice(1));
    }
    return cwds;
  } catch {
    return new Map();
  }
}

/** Running sessions: "agent:id" → { pid, chain }. */
function liveSessions(sessions) {
  const live = new Map();
  const procs = processes();
  const parents = new Map(procs.map((p) => [p.pid, p.ppid]));
  const alive = new Set(procs.map((p) => p.pid));
  const dir = path.join(HOME, ".claude", "sessions");
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)); } catch { /* none */ }
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (s.sessionId && alive.has(s.pid)) live.set(`claude:${s.sessionId}`, { pid: s.pid, chain: chainOf(s.pid, parents) });
    } catch { /* being written */ }
  }
  // Codex and pi: the program's own name first in its command, or after node.
  const agentOf = (command) => {
    const words = command.split(/\s+/).slice(0, 2).map((w) => w.split("/").pop());
    return words[0] === "codex" || (words[0] === "node" && words[1] === "codex") ? "codex"
      : words[0] === "pi" || (words[0] === "node" && words[1] === "pi") ? "pi" : null;
  };
  const running = procs.map((p) => ({ ...p, agent: agentOf(p.command) })).filter((p) => p.agent);
  // A wrapper starts the real binary as its child: keep the outermost of a chain.
  const ids = new Set(running.map((p) => p.pid));
  const outer = running.filter((p) => !ids.has(p.ppid));
  const cwds = cwdsOf(outer.map((p) => p.pid));
  for (const p of outer) {
    const cwd = cwds.get(p.pid);
    if (!cwd) continue;
    const match = sessions
      .filter((s) => s.agent === p.agent && s.cwd === cwd && s.updated >= p.start - 1000)
      .sort((a, b) => b.updated - a.updated)[0];
    if (match && !live.has(`${match.agent}:${match.id}`)) live.set(`${match.agent}:${match.id}`, { pid: p.pid, chain: chainOf(p.pid, parents) });
  }
  return live;
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const began = Date.now();
  const cacheDir = arg("cache", null);
  const limit = Number(arg("limit", 500)) || 500;
  const cacheFile = cacheDir ? path.join(cacheDir, "index.json") : null;
  let cache = { version: VERSION, files: {} };
  if (cacheFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      if (saved?.version === VERSION && saved.files) cache = saved;
    } catch { /* first run */ }
  }
  let names = null;
  const namesFile = path.join(HOME, ".codex", "session_index.jsonl");
  let namesStamp = 0;
  try { namesStamp = fs.statSync(namesFile).mtimeMs; } catch { /* none */ }
  const files = {};
  const sessions = [];
  for (const { agent, file } of listFiles()) {
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    const known = cache.files[file];
    // Codex titles live in another file: its change re-reads Codex sessions too.
    const fresh = known && known.size === st.size && known.mtime === st.mtimeMs && (agent !== "codex" || known.names === namesStamp);
    let entry = fresh ? known.entry : undefined;
    if (!fresh) {
      try {
        const ends = readEnds(file, st.size);
        if (agent === "codex") {
          names ??= codexNames((() => { try { return fs.readFileSync(namesFile, "utf8"); } catch { return ""; } })());
          entry = codexSession(file, ends, names);
        } else entry = agent === "claude" ? claudeSession(file, ends) : piSession(file, ends);
      } catch {
        entry = null;
      }
    }
    files[file] = { size: st.size, mtime: st.mtimeMs, entry: entry ?? null, ...(agent === "codex" ? { names: namesStamp } : {}) };
    if (entry) sessions.push({ ...entry, updated: Math.round(st.mtimeMs) });
  }
  sessions.sort((a, b) => b.updated - a.updated);
  // The same session written to twice (a resumed Codex thread): the newest file wins.
  const seen = new Set();
  const unique = sessions.filter((s) => {
    const key = `${s.agent}:${s.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const live = liveSessions(unique);
  const shown = unique.slice(0, limit);
  // A running one stays on the list even when it's older than the limit.
  for (const s of unique.slice(limit)) if (live.has(`${s.agent}:${s.id}`)) shown.push(s);
  for (const s of shown) {
    const l = live.get(`${s.agent}:${s.id}`);
    if (l) s.live = l;
  }
  if (cacheFile) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmp = `${cacheFile}.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, files }));
      fs.renameSync(tmp, cacheFile);
    } catch { /* next run reads them again */ }
  }
  process.stdout.write(JSON.stringify({ sessions: shown, total: unique.length, took: Date.now() - began }));
}

// Run, unless a test imports it. The mod starts it through the Stow link, so compare real paths.
const self = fileURLToPath(import.meta.url);
const started = (() => { try { return fs.realpathSync(process.argv[1] ?? ""); } catch { return ""; } })();
if (started === fs.realpathSync(self)) main();
