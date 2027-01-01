#!/usr/bin/env node
// collect.mjs: what the agents on this machine used, for Myazin's Usage. Node 26, no
// dependencies, so the mod can run the same file here or hand it to another machine
// (`node --input-type=module -e <this file> -- <args>`).
//
// Reads Claude Code transcripts, Codex sessions, Pi sessions and Qwen Code's usage log.
// Each file is read once: the scan state in the cache folder remembers how far every file
// was read and what it held, so a later run reads only what was appended. A file the agent
// deletes keeps its share in the state, so totals never shrink. Prints one JSON object on
// stdout: hourly rows for the recent days, daily rows for all time, the sessions, the limits
// the agents reported and, with --online, DeepSeek's balance, the quotas
// of z.ai and Qwen, and Claude's weekly limit for Fable.
//
//   node collect.mjs [--cache DIR] [--tz ZONE] [--agents claude,codex,pi,qwen]
//                    [--online claude,deepseek,zai,qwen] [--prices JSON] [--hours 192]

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = 2;
const HOME = os.homedir();
const HOUR = 3600e3;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
const list = (s) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const CACHE = arg("cache", path.join(process.env.XDG_CACHE_HOME || path.join(HOME, ".cache"), "herdr-app", "myazin-usage"));
const TZ = arg("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
const AGENTS = new Set(list(arg("agents", "claude,codex,pi,qwen")));
const ONLINE = new Set(list(arg("online", "")));
const RECENT_HOURS = Number(arg("hours", "192")) || 192;
let CUSTOM_PRICES = {};
try {
  const p = JSON.parse(arg("prices", "{}"));
  CUSTOM_PRICES = p && typeof p === "object" && !Array.isArray(p) ? p : {};
} catch {
  CUSTOM_PRICES = {};
}
// What this run was asked for: a run that only waits for another reuses its result only
// when that one was asked the same.
const SIGNATURE = JSON.stringify([VERSION, TZ, [...AGENTS].sort(), [...ONLINE].sort(), CUSTOM_PRICES, RECENT_HOURS]);

const STATE = path.join(CACHE, `scan-v${VERSION}.json`);
const LAST = path.join(CACHE, "last.json");
const LOCK = path.join(CACHE, "lock");
const CLAUDE_QUOTA = path.join(CACHE, "claude-quota.json");
const problems = [];

// ---------------------------------------------------------------- small helpers

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

// Atomic and private: a reader never sees half a file, and other users see nothing.
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function walk(root, test, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) walk(full, test, out);
    else if (e.isFile() && test(e.name)) out.push(full);
  }
  return out;
}

// The lines appended to `file` since `offset`: whole lines only, split on raw bytes so a
// character cut by a chunk's edge is never decoded in halves; a line still being written
// is read next time. Returns the new offset.
function readNewLines(file, offset, size, onLine) {
  const fd = fs.openSync(file, "r");
  try {
    const CHUNK = 4 << 20;
    let pos = offset;
    let done = offset;
    let carry = Buffer.alloc(0);
    while (pos < size) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - pos));
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      pos += n;
      const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      let start = 0;
      for (let nl = buf.indexOf(10, start); nl !== -1; nl = buf.indexOf(10, start)) {
        if (nl > start) onLine(buf.toString("utf8", start, nl));
        start = nl + 1;
      }
      carry = Buffer.from(buf.subarray(start));
      done = pos - carry.length;
    }
    return done;
  } finally {
    fs.closeSync(fd);
  }
}

// A short, stable fingerprint of a reply id, for spotting the same reply in two files.
function hash(s) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// ---------------------------------------------------------------- prices

// USD per million tokens, per provider. Pi's model store (~/.pi/agent/models-store.json)
// lists Anthropic's and OpenAI's models with their prices; one model id can appear under
// several providers at different prices, so each agent looks in its own providers first.
// Custom prices from the mod's settings win. A model without a price shows "no price".
function loadPrices() {
  const byProvider = new Map();
  const store = readJson(path.join(HOME, ".pi", "agent", "models-store.json"), {});
  for (const [provider, entry] of Object.entries(isObject(store) ? store : {})) {
    const table = new Map();
    for (const m of entry?.models ?? [])
      if (m?.id && isObject(m.cost) && (m.cost.input || m.cost.output)) table.set(String(m.id).toLowerCase(), m.cost);
    byProvider.set(provider, table);
  }
  return byProvider;
}
const PRICES = loadPrices();
// A change of prices reads everything again: a reply's cost is worked out when it's read.
const PRICE_HASH = hash(JSON.stringify([[...PRICES].map(([p, t]) => [p, [...t]]), CUSTOM_PRICES]));

function escape(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

function priceOf(model, providers) {
  const id = String(model ?? "").toLowerCase();
  for (const [k, v] of Object.entries(CUSTOM_PRICES)) if (k.toLowerCase() === id && isObject(v)) return v;
  for (const [k, v] of Object.entries(CUSTOM_PRICES))
    if (k.includes("*") && isObject(v) && new RegExp(`^${k.toLowerCase().split("*").map(escape).join(".*")}$`).test(id)) return v;
  const tables = providers.map((p) => PRICES.get(p)).filter(Boolean);
  for (const t of tables) if (t.has(id)) return t.get(id);
  // Dated ids (claude-haiku-4-5-20251001) fall back to the longest listed prefix.
  let best = null;
  for (const t of tables) for (const [k, v] of t) if (id.startsWith(k) && (!best || k.length > best[0].length)) best = [k, v];
  return best ? best[1] : null;
}

// The tier above a prompt size, when a model has one.
function tierOf(cost, prompt) {
  let use = cost;
  for (const t of cost.tiers ?? []) if (prompt > (t.inputTokensAbove ?? Infinity)) use = { ...cost, ...t };
  return use;
}

// ---------------------------------------------------------------- providers

// Which subscription or account a model's tokens go to. Claude Code and Codex can also
// run other providers' models through a gateway.
function providerOf(model, hint) {
  const m = String(model ?? "").toLowerCase();
  const h = String(hint ?? "").toLowerCase();
  if (h === "openai-codex" || h === "openai") return "openai";
  if (h === "kimi-coding" || h === "kimi" || h === "moonshot") return "kimi";
  if (h === "zai" || h === "z.ai" || h === "zhipu") return "zai";
  if (h === "anthropic") return "anthropic";
  if (/deepseek/.test(h)) return "deepseek";
  if (/qwen|dashscope|alibaba/.test(h)) return "qwen";
  if (/claude|^(sonnet|opus|haiku|fable)/.test(m)) return "anthropic";
  if (/^glm|zai/.test(m)) return "zai";
  if (/deepseek/.test(m)) return "deepseek";
  if (/qwen/.test(m)) return "qwen";
  if (/kimi|^k\d/.test(m)) return "kimi";
  if (/^(gpt|o\d|codex)/.test(m)) return "openai";
  return h || "other";
}

// ---------------------------------------------------------------- days

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const dayCache = new Map();
// The local day of a moment. Zones are offset by whole quarter hours, so a quarter hour is
// all one day.
function dayOf(ts) {
  const slot = Math.floor(ts / 900e3);
  let d = dayCache.get(slot);
  if (!d) dayCache.set(slot, (d = dayFormat.format(new Date(slot * 900e3))));
  return d;
}

// Minutes east of UTC in the zone, now: the mod draws local times with it.
function offsetOf(tz, at) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / 60e3) * 60e3) / 60e3);
}

// ---------------------------------------------------------------- the scan state

// state.files[path] = { agent, size, mtime, ino, offset, session, project, rows, ids, first, last, ... }
// rows: { "<epoch hour>|<local day>|<provider>|<model>":
//         [input, output, cacheRead, cacheWrite, cost, replies, priced, unpricedTokens] }
// input is the uncached prompt; cost is USD over the `priced` replies.
// A file gone from disk stays, `retired`, with its rows and reply ids.
function emptyFile(agent) {
  return { agent, size: 0, mtime: 0, ino: 0, offset: 0, session: null, project: null, rows: {}, ids: [], first: 0, last: 0 };
}

// Adds a reply, or with `replies` 0 a correction to one already counted.
function addRow(target, ts, provider, model, input, output, cacheRead, cacheWrite, cost, replies = 1) {
  if (!Number.isFinite(ts) || ts <= 0) return;
  const key = `${Math.floor(ts / HOUR)}|${dayOf(ts)}|${provider}|${model}`;
  const r = (target.rows[key] ??= [0, 0, 0, 0, 0, 0, 0, 0]);
  const tokens = num(input) + num(output) + num(cacheRead) + num(cacheWrite);
  r[0] += num(input);
  r[1] += num(output);
  r[2] += num(cacheRead);
  r[3] += num(cacheWrite);
  if (cost !== null && Number.isFinite(cost)) {
    r[4] += cost;
    r[6] += replies;
  } else r[7] += tokens;
  r[5] += replies;
  if (replies) {
    if (!target.first || ts < target.first) target.first = ts;
    if (ts > target.last) target.last = ts;
  }
}

const time = (v) => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v ?? ""));

// ---------------------------------------------------------------- Claude Code

function claudeCost(model, u) {
  const p = priceOf(model, ["anthropic"]);
  if (!p) return null;
  const input = num(u.input_tokens);
  const read = num(u.cache_read_input_tokens);
  const write = num(u.cache_creation_input_tokens);
  const c = tierOf(p, input + read + write);
  // A one-hour cache write costs twice the input price; a five-minute one the listed
  // cache-write price, else 1.25 times the input price.
  const oneHour = Math.min(write, num(u.cache_creation?.ephemeral_1h_input_tokens));
  const fiveMin = write - oneHour;
  const writeCost = fiveMin * (c.cacheWrite || num(c.input) * 1.25) + oneHour * num(c.input) * 2;
  return (input * num(c.input) + num(u.output_tokens) * num(c.output) + read * num(c.cacheRead) + writeCost) / 1e6;
}

function claudeLine(f, line, seen) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) {
    if (!f.project && line.includes('"cwd"')) {
      const o = JSON.parse(line);
      if (isObject(o)) {
        if (typeof o.cwd === "string") f.project = o.cwd;
        if (typeof o.sessionId === "string") f.session ??= o.sessionId;
      }
    }
    return;
  }
  const o = JSON.parse(line);
  if (!isObject(o)) return;
  if (typeof o.cwd === "string" && !f.project) f.project = o.cwd;
  if (typeof o.sessionId === "string") f.session ??= o.sessionId;
  const m = o.message;
  if (o.type !== "assistant" || !isObject(m) || !isObject(m.usage) || m.model === "<synthetic>") return;
  const u = m.usage;
  const id = hash(`${m.id}:${o.requestId ?? ""}`);
  const provider = providerOf(m.model);
  const model = String(m.model ?? "unknown");
  const cost = typeof o.costUSD === "number" ? o.costUSD : provider === "anthropic" ? claudeCost(model, u) : null;
  const vals = [num(u.input_tokens), num(u.output_tokens), num(u.cache_read_input_tokens), num(u.cache_creation_input_tokens)];
  // A streamed reply is written once per content block, each with the usage so far: the
  // last one counts. Correct the reply already counted by the difference.
  const prev = f.reply;
  if (prev && prev.id === id) {
    const d = vals.map((v, i) => v - prev.vals[i]);
    const dc = cost === null || prev.cost === null ? null : cost - prev.cost;
    if (d.some((x) => x !== 0) || (dc !== null && dc !== 0)) addRow(f, prev.ts, prev.provider, prev.model, d[0], d[1], d[2], d[3], dc ?? (prev.cost === null ? null : 0), 0);
    f.reply = { ...prev, vals, cost };
    return;
  }
  // A forked or resumed transcript copies earlier replies: count each once.
  if (seen.has(id)) return;
  seen.add(id);
  f.ids.push(id);
  const ts = time(o.timestamp);
  addRow(f, ts, provider, model, vals[0], vals[1], vals[2], vals[3], cost);
  f.reply = { id, ts, provider, model, vals, cost };
}

// ---------------------------------------------------------------- Codex

function codexCost(model, u) {
  const p = priceOf(model, ["openai-codex", "openai"]);
  if (!p) return null;
  const cached = num(u.cached_input_tokens);
  const input = Math.max(0, num(u.input_tokens) - cached);
  const c = tierOf(p, num(u.input_tokens));
  return (input * num(c.input) + num(u.output_tokens) * num(c.output) + cached * num(c.cacheRead) + num(u.cache_write_input_tokens) * num(c.cacheWrite)) / 1e6;
}

function codexLine(f, line) {
  const kind = /"type":"(session_meta|turn_context|token_usage_record|event_msg)"/.exec(line)?.[1];
  if (!kind) return;
  if (kind === "event_msg" && !line.includes('"token_count"')) return;
  const o = JSON.parse(line);
  if (!isObject(o)) return;
  const p = isObject(o.payload) ? o.payload : {};
  const ts = time(o.timestamp);
  if (o.type === "session_meta") {
    f.project = typeof p.cwd === "string" ? p.cwd : f.project;
    f.session = p.id ?? p.session_id ?? f.session;
    f.provider = p.model_provider ?? f.provider;
    if (typeof p.creator_account_id === "string" && p.creator_account_id) f.account = p.creator_account_id;
    // A subagent's session repeats its parent's limits: keep only the parent's.
    f.child = Boolean(isObject(p.source) && p.source.subagent);
    return;
  }
  if (o.type === "turn_context") {
    f.model = p.model ?? f.model;
    if (typeof p.cwd === "string" && !f.project) f.project = p.cwd;
    return;
  }
  if (o.type === "token_usage_record") {
    // One line per model reply with its own usage. A file that has them counts only them.
    f.records = true;
    const u = isObject(p.usage) ? p.usage : {};
    const model = String(p.model ?? f.model ?? "unknown");
    const cached = num(u.cached_input_tokens);
    addRow(f, ts, providerOf(model, f.provider), model, Math.max(0, num(u.input_tokens) - cached), num(u.output_tokens), cached, num(u.cache_write_input_tokens), codexCost(model, u));
    return;
  }
  // event_msg token_count: the limits, and the usage of sessions older than the records,
  // from the growth of the running total. Kept apart and used only without records.
  if (isObject(p.rate_limits) && !f.child) {
    const rl = p.rate_limits;
    if (rl.limit_id === undefined || rl.limit_id === "codex") f.limits = { at: ts, primary: rl.primary ?? null, secondary: rl.secondary ?? null, plan: rl.plan_type ?? null, account: f.account ?? null };
  }
  const total = p.info?.total_token_usage;
  if (!isObject(total)) return;
  const prev = f.total ?? { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
  const now = { input_tokens: num(total.input_tokens), cached_input_tokens: num(total.cached_input_tokens), output_tokens: num(total.output_tokens) };
  if (now.input_tokens + now.output_tokens <= prev.input_tokens + prev.output_tokens) return;
  const d = {
    input_tokens: Math.max(0, now.input_tokens - prev.input_tokens),
    cached_input_tokens: Math.max(0, now.cached_input_tokens - prev.cached_input_tokens),
    output_tokens: Math.max(0, now.output_tokens - prev.output_tokens),
  };
  f.total = now;
  const model = String(f.model ?? "unknown");
  f.count ??= { rows: {}, first: 0, last: 0 };
  addRow(f.count, ts, providerOf(model, f.provider), model, Math.max(0, d.input_tokens - d.cached_input_tokens), d.output_tokens, d.cached_input_tokens, 0, codexCost(model, d));
}

// ---------------------------------------------------------------- Pi

function piLine(f, line, seen) {
  if (!line.includes('"usage"')) {
    if (line.includes('"type":"session"')) {
      const o = JSON.parse(line);
      if (isObject(o)) {
        f.project = typeof o.cwd === "string" ? o.cwd : f.project;
        f.session = o.id ?? f.session;
      }
    }
    return;
  }
  const o = JSON.parse(line);
  if (!isObject(o)) return;
  const m = o.message;
  if (o.type !== "message" || !isObject(m) || m.role !== "assistant" || !isObject(m.usage)) return;
  // A branched or copied session repeats entries with the same id and time: count once.
  const id = hash(`pi:${o.id ?? ""}:${m.timestamp ?? o.timestamp ?? ""}`);
  if (o.id) {
    if (seen.has(id)) return;
    seen.add(id);
    f.ids.push(id);
  }
  const u = m.usage;
  // Pi works the price out itself; a zero total means it had none.
  const cost = typeof u.cost?.total === "number" && u.cost.total > 0 ? u.cost.total : null;
  const model = String(m.model ?? "unknown");
  addRow(f, time(m.timestamp ?? o.timestamp), providerOf(model, m.provider), model, num(u.input), num(u.output), num(u.cacheRead), num(u.cacheWrite), cost);
}

// ---------------------------------------------------------------- Qwen Code

const QWEN = process.env.QWEN_HOME || path.join(HOME, ".qwen");

// Qwen's usage log has no folder: its chats do (projects/<slug>/chats/<session>.jsonl).
function qwenSessions(state) {
  const map = (state.qwenCwd ??= {});
  for (const file of walk(path.join(QWEN, "projects"), (n) => /^[0-9a-f-]{36}\.jsonl$/.test(n))) {
    const id = path.basename(file, ".jsonl");
    if (map[id]) continue;
    try {
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(8192);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(buf.toString("utf8", 0, n))?.[1];
      if (cwd) map[id] = JSON.parse(`"${cwd}"`);
    } catch {}
  }
  return map;
}

function qwenLine(f, line) {
  const o = JSON.parse(line);
  if (!isObject(o) || !o.model || !o.timestamp) return;
  const cached = num(o.cachedTokens);
  // totalTokens is input plus output: the thoughts are already in the output.
  const s = ((f.bySession ??= {})[o.sessionId ?? "unknown"] ??= { rows: {}, first: 0, last: 0 });
  addRow(s, time(o.timestamp), "qwen", String(o.model), Math.max(0, num(o.inputTokens) - cached), num(o.outputTokens), cached, 0, null);
}

// ---------------------------------------------------------------- the scan

function sources() {
  const out = [];
  if (AGENTS.has("claude")) {
    const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), "projects");
    for (const file of walk(root, (n) => n.endsWith(".jsonl"))) out.push(["claude", file]);
  }
  if (AGENTS.has("codex")) {
    const root = path.join(process.env.CODEX_HOME || path.join(HOME, ".codex"), "sessions");
    for (const file of walk(root, (n) => n.endsWith(".jsonl"))) out.push(["codex", file]);
  }
  if (AGENTS.has("pi")) {
    const root = path.join(process.env.PI_CODING_AGENT_DIR || path.join(HOME, ".pi", "agent"), "sessions");
    for (const file of walk(root, (n) => n.endsWith(".jsonl"))) out.push(["pi", file]);
  }
  if (AGENTS.has("qwen")) {
    for (const file of walk(path.join(QWEN, "usage"), (n) => /^token-usage-.*\.jsonl$/.test(n))) out.push(["qwen", file]);
  }
  return out;
}

function scan(state) {
  const files = (state.files ??= {});
  const found = sources();
  const present = new Set(found.map(([, file]) => file));
  // Gone from disk: keep the share, drop what's only needed to read on.
  for (const [file, f] of Object.entries(files))
    if (!present.has(file) && !f.retired) {
      f.retired = true;
      delete f.reply;
      delete f.total;
    }
  // Reply ids already counted, here and in retired files.
  const seen = new Set();
  for (const f of Object.values(files)) for (const id of f.ids ?? []) seen.add(id);
  let read = 0;
  for (const [agent, file] of found) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    let f = files[file];
    if (f && !f.retired && f.agent === agent && st.size === f.size && st.mtimeMs === f.mtime && st.ino === f.ino) continue;
    // New, back from retirement, replaced, shrunk or rewritten in place: from the start.
    const rewritten = f && (f.retired || f.agent !== agent || st.ino !== f.ino || st.size < f.offset || (st.size === f.size && st.mtimeMs !== f.mtime));
    if (!f || rewritten) {
      if (f) for (const id of f.ids ?? []) seen.delete(id);
      f = files[file] = emptyFile(agent);
    }
    const handler = agent === "claude" ? (l) => claudeLine(f, l, seen) : agent === "codex" ? (l) => codexLine(f, l) : agent === "pi" ? (l) => piLine(f, l, seen) : (l) => qwenLine(f, l);
    let bad = 0;
    const onLine = (l) => {
      try {
        handler(l);
      } catch {
        bad++;
      }
    };
    try {
      f.offset = readNewLines(file, f.offset, st.size, onLine);
      Object.assign(f, { size: st.size, mtime: st.mtimeMs, ino: st.ino });
      read++;
      if (bad) problems.push(`${agent}: ${bad} unreadable line${bad > 1 ? "s" : ""} in ${path.basename(file)}`);
    } catch (e) {
      // Rows may be half added: forget the file and read it whole next time.
      for (const id of f.ids ?? []) seen.delete(id);
      delete files[file];
      problems.push(`${agent}: ${path.basename(file)}: ${e.code ?? "read error"}`);
    }
  }
  return read;
}

// ---------------------------------------------------------------- output

function aggregate(state) {
  const days = {};
  const hours = {};
  const sessions = {};
  const minHour = Math.floor(Date.now() / HOUR) - RECENT_HOURS;
  const qwenCwd = AGENTS.has("qwen") ? qwenSessions(state) : {};
  const put = (agent, project, source, sessionKey) => {
    const s = (sessions[sessionKey] ??= { agent, project, first: 0, last: 0, tokens: 0, cost: 0, priced: 0, n: 0, models: {} });
    for (const [key, r] of Object.entries(source.rows ?? {})) {
      const [hour, day, provider, model] = key.split("|");
      const h = Number(hour);
      const tail = `${agent}|${provider}|${model}|${project ?? ""}`;
      const d = (days[`${day}|${tail}`] ??= [0, 0, 0, 0, 0, 0, 0, 0]);
      for (let i = 0; i < 8; i++) d[i] += r[i] ?? 0;
      if (h >= minHour) {
        const x = (hours[`${h}|${tail}`] ??= [0, 0, 0, 0, 0, 0, 0, 0]);
        for (let i = 0; i < 8; i++) x[i] += r[i] ?? 0;
      }
      const tokens = r[0] + r[1] + r[2] + r[3];
      s.tokens += tokens;
      s.cost += r[4];
      s.priced += r[6];
      s.n += r[5];
      s.models[model] = (s.models[model] ?? 0) + tokens;
    }
    if (source.first && (!s.first || source.first < s.first)) s.first = source.first;
    if (source.last > s.last) s.last = source.last;
  };
  for (const [file, f] of Object.entries(state.files ?? {})) {
    if (!AGENTS.has(f.agent)) continue;
    if (f.agent === "qwen") {
      for (const [sid, q] of Object.entries(f.bySession ?? {})) put("qwen", qwenCwd[sid] ?? null, q, `qwen:${sid}`);
      continue;
    }
    const sid = f.session ?? path.basename(file, ".jsonl");
    // Codex: the per-reply records when the file has them, else the running totals.
    const source = f.agent === "codex" && !f.records ? (f.count ?? { rows: {} }) : f;
    put(f.agent, f.project, source, `${f.agent}:${sid}`);
  }
  // Recent sessions are enough for the dashboard's list.
  const cutoff = Date.now() - 400 * 24 * HOUR;
  const top = Object.entries(sessions)
    .filter(([, s]) => s.tokens > 0 && s.last >= cutoff)
    .map(([id, s]) => {
      const model = Object.entries(s.models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      return { id, agent: s.agent, project: s.project, first: s.first, last: s.last, tokens: s.tokens, cost: s.priced ? s.cost : null, model };
    })
    .sort((a, b) => b.last - a.last)
    .slice(0, 3000);
  return { days, hours, sessions: top };
}

// ---------------------------------------------------------------- limits

// The account a reading belongs to: a stable id, and an email to show when known.
const accountOf = (id, email = null) => (id ? { id: String(id), label: typeof email === "string" && email ? email : null } : null);

// Claude Code's signed-in account, from its config (~/.claude.json, or the one in
// CLAUDE_CONFIG_DIR).
function claudeAccount() {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const c = readJson(dir ? path.join(dir, ".claude.json") : path.join(HOME, ".claude.json"), null);
  const a = isObject(c?.oauthAccount) ? c.oauthAccount : null;
  return a?.accountUuid ? accountOf(a.accountUuid, a.emailAddress) : null;
}

// The statusline writes one file per account (claude-quota.<account>.json) with the
// account inside; an older single claude-quota.json counts for the signed-in account when
// that account has no file of its own.
function claudeLimits() {
  let names = [];
  try {
    names = fs.readdirSync(CACHE).filter((n) => /^claude-quota(\.[A-Za-z0-9-]+)?\.json$/.test(n));
  } catch {}
  const current = claudeAccount();
  const best = new Map();
  for (const name of names) {
    const file = path.join(CACHE, name);
    const q = readJson(file, null);
    if (!isObject(q)) continue;
    const account = isObject(q.account) && q.account.id ? accountOf(q.account.id, q.account.email) : name === "claude-quota.json" ? current : null;
    let at = q.at;
    if (!at) {
      try {
        at = fs.statSync(file).mtimeMs;
      } catch {}
    }
    const windows = [];
    if (Number.isFinite(q.fiveHour?.pct)) windows.push({ id: "5h", length: 5 * HOUR, pct: q.fiveHour.pct, resets: time(q.fiveHour.resets) || null });
    if (Number.isFinite(q.week?.pct)) windows.push({ id: "week", length: 168 * HOUR, pct: q.week.pct, resets: time(q.week.resets) || null });
    // Nobody will read a limit of an account that isn't signed in once it has reset: it goes.
    // The signed-in account's stays, to say that a new reading is awaited.
    const listed = account?.id && current && account.id !== current.id ? windows.filter((w) => !w.resets || w.resets > Date.now()) : windows;
    if (!listed.length) continue;
    const key = account?.id ?? "";
    const own = name !== "claude-quota.json";
    const old = best.get(key);
    if (!old || (own && !old.own) || (own === old.own && at > old.at)) best.set(key, { provider: "anthropic", source: "claude", at, account, windows: listed, own });
  }
  return [...best.values()].map(({ own, ...l }) => l);
}

// The weekly limit Claude Code has for Fable, which the statusline doesn't get. One get_usage
// control request to the installed Claude Code, in safe mode (no hooks, no MCP servers), with
// no prompt and no session kept; its own sign-in makes the call. The Agent SDK declares the
// reply and calls the request experimental, so anything unexpected is "not known" and the last
// reading stands until it resets. The idea and the request are agent-usage's
// (stefanoginella/herdr-powertools).
function claudeUsage(timeout = 15000) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // The subscription's limits, not a key's.
    // Where Claude Code's own installer puts it, which an app's PATH may lack.
    env.PATH = [env.PATH, path.join(HOME, ".local/bin")].filter(Boolean).join(path.delimiter);
    const child = spawn(
      "claude",
      ["-p", "--safe-mode", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
      { cwd: HOME, env, stdio: ["pipe", "pipe", "ignore"] },
    );
    let text = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("timed out"));
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(e.code === "ENOENT" ? "the claude program was not found" : "request refused"));
    });
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (text.length < 1e6) text += chunk;
    });
    child.on("close", () => {
      clearTimeout(timer);
      for (const line of text.split("\n")) {
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m?.type !== "control_response" || m.response?.request_id !== "usage") continue;
        const limits = m.response.response?.rate_limits;
        if (m.response.subtype === "success" && isObject(limits)) return resolve(limits);
      }
      reject(new Error("no quota in the reply"));
    });
    child.stdin.end(JSON.stringify({ type: "control_request", request_id: "usage", request: { subtype: "get_usage", skip_behaviors: true } }) + "\n");
  });
}

async function claudeFable(state) {
  const account = claudeAccount();
  const now = Date.now();
  let problem = null;
  try {
    const models = (await claudeUsage()).model_scoped;
    if (Array.isArray(models)) {
      const w = models.find((m) => m?.display_name === "Fable");
      const resets = Date.parse(w?.resets_at);
      if (!w) delete state.claudeFable; // The plan has no such limit now.
      else if (Number.isFinite(w.utilization) && resets > now) state.claudeFable = { at: now, account: account?.id ?? "", pct: w.utilization, resets };
    }
  } catch (e) {
    problem = { provider: "anthropic", who: "claude", error: e.message };
  }
  const f = state.claudeFable;
  const windows = f && f.account === (account?.id ?? "") && f.resets > now ? [{ id: "fable", length: 168 * HOUR, pct: f.pct, resets: f.resets }] : [];
  return [...(windows.length ? [{ provider: "anthropic", source: "claude", at: f.at, account, windows }] : []), ...(problem ? [problem] : [])];
}

// Codex: each session names the account it ran under (creator_account_id); the newest
// reading of each account counts. Emails come from auth.json, remembered per account
// because only the signed-in one is there.
function codexLimits(state) {
  try {
    const auth = readJson(path.join(process.env.CODEX_HOME || path.join(HOME, ".codex"), "auth.json"), null);
    const id = auth?.tokens?.account_id;
    const claims = JSON.parse(Buffer.from(String(auth?.tokens?.id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8"));
    if (typeof id === "string" && typeof claims?.email === "string") (state.codexAccounts ??= {})[id] = claims.email;
  } catch {}
  const best = new Map();
  for (const f of Object.values(state.files ?? {})) {
    if (f.agent !== "codex" || !f.limits) continue;
    const key = f.limits.account ?? "";
    const old = best.get(key);
    if (!old || f.limits.at > old.at) best.set(key, f.limits);
  }
  const out = [];
  for (const [key, l] of best) {
    const windows = [];
    for (const w of [l.primary, l.secondary]) {
      if (!isObject(w) || !Number.isFinite(w.used_percent)) continue;
      const minutes = num(w.window_minutes);
      windows.push({ id: minutes >= 10000 ? "week" : minutes === 300 ? "5h" : `${minutes}m`, length: minutes * 60e3, pct: w.used_percent, resets: time(w.resets_at) || null });
    }
    if (windows.length) out.push({ provider: "openai", source: "codex", at: l.at, plan: l.plan, account: accountOf(key, state.codexAccounts?.[key]), windows });
  }
  return out;
}

// An API key from the environment, else from the person's interactive shell: Herdr runs
// programs with the login environment, and keys often live in what ~/.zshrc sources. Only
// the one variable is asked for; the key stays in this process, never printed or saved.
const KEY_SHAPE = /^[\x21-\x7e]{8,4096}$/;
function apiKey(name) {
  const fromEnv = process.env[name];
  if (fromEnv) return KEY_SHAPE.test(fromEnv) ? fromEnv : null;
  const shell = process.env.SHELL || "/bin/zsh";
  if (!/(^|\/)(zsh|bash)$/.test(shell) || !/^[A-Z_]+$/.test(name)) return null;
  try {
    const out = execFileSync(shell, ["-ic", `printf '\\0%s\\0' "$${name}"`], { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] });
    const parts = out.split("\0");
    const key = parts.length >= 3 ? parts[parts.length - 2] : "";
    return KEY_SHAPE.test(key) ? key : null;
  } catch {
    return null;
  }
}

// Every variable whose name starts with the prefix, from the environment and the shell,
// for the providers that may have more than one account (DEEPSEEK_API_KEY_WORK). Only those
// names are asked for; the values stay in this process.
function apiKeys(prefix) {
  const out = {};
  const shell = process.env.SHELL || "/bin/zsh";
  if (/^[A-Z_]+$/.test(prefix) && /(^|\/)(zsh|bash)$/.test(shell)) {
    const script = /zsh$/.test(shell)
      ? `printf '\\0MARK\\0'; for n in \${(k)parameters[(I)${prefix}*]}; do printf '%s\\0%s\\0' "$n" "\${(P)n}"; done`
      : `printf '\\0MARK\\0'; for n in $(compgen -v ${prefix}); do printf '%s\\0%s\\0' "$n" "\${!n}"; done`;
    try {
      const raw = execFileSync(shell, ["-ic", script], { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] });
      const parts = raw.slice(raw.lastIndexOf("\0MARK\0") + 6).split("\0");
      for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i].startsWith(prefix) && KEY_SHAPE.test(parts[i + 1])) out[parts[i]] = parts[i + 1];
    } catch {}
  }
  for (const [n, v] of Object.entries(process.env)) if (n.startsWith(prefix) && v) out[n] = KEY_SHAPE.test(v) ? v : null;
  for (const n of Object.keys(out)) if (!out[n]) delete out[n];
  return out;
}

// A fixed word for what went wrong: provider messages and exceptions can quote the request,
// its headers included, so none of their text is passed on.
async function getJson(url, headers) {
  let r;
  try {
    r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new Error(e?.name === "TimeoutError" ? "timed out" : "network error");
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  try {
    return JSON.parse(await r.text());
  } catch {
    throw new Error("unreadable reply");
  }
}

// DeepSeek: a prepaid balance (https://api-docs.deepseek.com/api/get-user-balance), and,
// with the web session's token (localStorage.userToken of platform.deepseek.com, in
// DEEPSEEK_WEB_TOKEN), the cost by day and model the page platform.deepseek.com/usage
// shows. That endpoint is not documented; without the token the card shows the balance.
const DEEPSEEK_DAYS = 30;
async function deepseekDaily(key) {
  if (!key) return null;
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" };
  const today = dayFormat.format(new Date());
  const [y, m] = today.split("-").map(Number);
  const months = [[y, m], m === 1 ? [y - 1, 12] : [y, m - 1]];
  const replies = await Promise.all(months.map(([yy, mm]) => getJson(`https://platform.deepseek.com/api/v0/usage/cost?month=${mm}&year=${yy}`, headers)));
  const byDay = {};
  for (const j of replies) {
    if (j?.code !== 0 || !Array.isArray(j.data?.biz_data)) throw new Error(j?.code === 40002 || j?.code === 40003 ? "DEEPSEEK_WEB_TOKEN has expired, copy localStorage.userToken from platform.deepseek.com again" : "cost request refused");
    const usd = j.data.biz_data.find((x) => x?.currency === "USD");
    for (const d of Array.isArray(usd?.days) ? usd.days : []) {
      if (typeof d?.date !== "string") continue;
      for (const row of Array.isArray(d.data) ? d.data : []) {
        const cost = (Array.isArray(row?.usage) ? row.usage : []).reduce((a, u) => a + (Number(u?.amount) || 0), 0);
        if (cost > 0 && typeof row.model === "string") (byDay[d.date] ??= {})[row.model] = cost;
      }
    }
  }
  const days = [];
  for (let i = DEEPSEEK_DAYS - 1; i >= 0; i--) {
    const date = dayFormat.format(new Date(Date.now() - i * 24 * HOUR));
    days.push({ date, models: byDay[date] ?? {} });
  }
  return { currency: "USD", days };
}

// One account per key: DEEPSEEK_API_KEY, and DEEPSEEK_API_KEY_<NAME> for more, each with
// its DEEPSEEK_WEB_TOKEN or DEEPSEEK_WEB_TOKEN_<NAME>. The name labels the card.
async function deepseek() {
  const keys = apiKeys("DEEPSEEK_");
  const accounts = Object.keys(keys)
    .map((n) => /^DEEPSEEK_API_KEY(?:_([A-Z0-9]+))?$/.exec(n))
    .filter(Boolean)
    .map((m) => m[1] ?? "");
  if (!accounts.length) return [{ provider: "deepseek", error: "DEEPSEEK_API_KEY is not set in the environment or the shell" }];
  return Promise.all(
    accounts.sort().map(async (suffix) => {
      const name = suffix.toLowerCase();
      const account = suffix ? accountOf(name, name) : null;
      const who = suffix ? `deepseek (${name})` : "deepseek";
      try {
        const [j, daily] = await Promise.all([
          getJson("https://api.deepseek.com/user/balance", { Authorization: `Bearer ${keys[suffix ? `DEEPSEEK_API_KEY_${suffix}` : "DEEPSEEK_API_KEY"]}`, Accept: "application/json" }),
          deepseekDaily(keys[suffix ? `DEEPSEEK_WEB_TOKEN_${suffix}` : "DEEPSEEK_WEB_TOKEN"]).catch((e) => ({ error: e.message })),
        ]);
        const infos = Array.isArray(j?.balance_infos) ? j.balance_infos : [];
        const b = infos.find((x) => x?.currency === "USD") ?? infos[0];
        if (!b) throw new Error("no balance in the reply");
        return {
          provider: "deepseek",
          who,
          account,
          at: Date.now(),
          balance: { amount: Number(b.total_balance ?? 0), currency: String(b.currency ?? "USD"), available: j.is_available !== false },
          ...(daily && !daily.error ? { daily } : {}),
          ...(daily?.error ? { warning: daily.error } : {}),
        };
      } catch (e) {
        return { provider: "deepseek", who, error: e.message };
      }
    }),
  );
}

// z.ai's coding plan. The endpoint and its units are not documented; the mapping is what
// the live replies and other clients show: unit 3 = hours, 4 = days, 5 = months, 6 = weeks.
const ZAI_UNIT = { 3: HOUR, 4: 24 * HOUR, 5: 30 * 24 * HOUR, 6: 168 * HOUR };
async function zai() {
  const key = apiKey("ZAI_API_KEY");
  if (!key) return { provider: "zai", error: "ZAI_API_KEY is not set in the environment or the shell" };
  try {
    const j = await getJson("https://api.z.ai/api/monitor/usage/quota/limit", { Authorization: key, Accept: "application/json", "Accept-Language": "en-US,en" });
    if (!isObject(j) || j.success === false) throw new Error("request refused");
    const windows = [];
    for (const l of Array.isArray(j.data?.limits) ? j.data.limits : []) {
      if (!isObject(l) || l.type === "TIME_LIMIT") continue; // the monthly MCP tool allowance
      const length = (ZAI_UNIT[l.unit] ?? 0) * (num(l.number) || 1);
      if (!length) continue;
      const id = length === 5 * HOUR ? "5h" : length === 168 * HOUR ? "week" : length >= 28 * 24 * HOUR ? "month" : `${Math.round(length / HOUR)}h`;
      windows.push({ id, length, pct: num(l.percentage), used: Number.isFinite(l.currentValue) ? l.currentValue : null, limit: Number.isFinite(l.usage) ? l.usage : null, resets: Number.isFinite(l.nextResetTime) ? l.nextResetTime : null });
    }
    return { provider: "zai", source: "online", at: Date.now(), plan: typeof j.data?.level === "string" ? j.data.level : null, windows };
  } catch (e) {
    return { provider: "zai", error: e.message };
  }
}

// Qwen's subscription (Qwen Code, Agent Mode, Coder, Deep Research share it): the weekly
// quota Qwen Code's own /usage shows, read with Qwen Code's sign-in. Its access token lives
// 15 minutes; every refresh replaces the refresh token too, with 30 more days, so the new
// pair has to go back into Qwen Code's file, under the lock Qwen Code itself takes
// (proper-lockfile: a folder beside the file, stale after a minute). Format and endpoints
// follow packages/core/src/qwen/subscription-session.ts of Qwen Code 0.34.
const QWEN_CREDENTIALS = path.join(QWEN, "subscription_credentials.json");
const QWEN_AUTH = "https://auth.qwen.ai";
const QWEN_CLIENT = "qwen-code-cli";
const QWEN_LOCK_STALE = 60e3;
const isToken = (v) => typeof v === "string" && KEY_SHAPE.test(v);

function qwenCredentials() {
  let c = null;
  try {
    c = JSON.parse(fs.readFileSync(QWEN_CREDENTIALS, { encoding: "utf8", flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW }));
  } catch {}
  if (!isObject(c?.tokens) || c.baseUrl !== QWEN_AUTH || c.clientId !== QWEN_CLIENT || !isToken(c.tokens.access_token) || !isToken(c.tokens.refresh_token)) throw new Error("not signed in, run qwen and sign in again");
  return c;
}

async function qwenLocked(run) {
  const dir = `${path.join(fs.realpathSync(QWEN), path.basename(QWEN_CREDENTIALS))}.lock`;
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e) {
      if (e?.code !== "EEXIST") throw new Error("the sign-in file could not be locked");
    }
    try {
      if (Date.now() - fs.statSync(dir).mtimeMs > QWEN_LOCK_STALE) {
        fs.rmdirSync(dir);
        continue;
      }
    } catch {}
    if (i >= 100) throw new Error("the sign-in file is busy");
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await run();
  } finally {
    try {
      fs.rmdirSync(dir);
    } catch {}
  }
}

async function qwenRefresh(c) {
  if (c.retryAfter?.refresh > Date.now()) throw new Error("HTTP 429");
  let r;
  let t;
  try {
    r = await fetch(`${QWEN_AUTH}/api/oauth/token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: QWEN_CLIENT, refresh_token: c.tokens.refresh_token }).toString(),
      // Shorter than the lock's stale age: nobody else may take the lock meanwhile.
      signal: AbortSignal.timeout(30000),
    });
    t = await r.json().catch(() => null);
  } catch (e) {
    throw new Error(e?.name === "TimeoutError" ? "timed out" : "network error");
  }
  if (t?.error === "invalid_grant") throw new Error("not signed in, run qwen and sign in again");
  if (r.status === 429) {
    const wait = Number(r.headers.get("Retry-After")) * 1000;
    if (wait > 0) writeJson(QWEN_CREDENTIALS, { ...c, retryAfter: { ...c.retryAfter, refresh: Date.now() + wait } });
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  if (!isToken(t?.access_token) || !isToken(t.refresh_token) || !(t.expires_in > 0)) throw new Error("unreadable reply");
  const tokens = { ...c.tokens, access_token: t.access_token, refresh_token: t.refresh_token, expires_in: t.expires_in, expiresAt: Date.now() + t.expires_in * 1000 };
  if (typeof t.scope === "string") tokens.scope = t.scope;
  writeJson(QWEN_CREDENTIALS, { ...c, tokens });
  return tokens.access_token;
}

// A token that still works: the saved one, or a new one when it is about to run out or was
// refused. Read again under the lock, as Qwen Code may have just refreshed it.
async function qwenToken(refused = null) {
  qwenCredentials();
  return qwenLocked(() => {
    const c = qwenCredentials();
    return c.tokens.expiresAt > Date.now() + 30e3 && c.tokens.access_token !== refused ? c.tokens.access_token : qwenRefresh(c);
  });
}

async function qwen() {
  const ask = (token) => getJson("https://api.qwen.ai/api/v1/usage", { Authorization: `Bearer ${token}`, Accept: "application/json" });
  try {
    const token = await qwenToken();
    const d = await ask(token).catch(async (e) => {
      if (e.message !== "HTTP 401") throw e;
      return ask(await qwenToken(token));
    });
    const left = d?.lowCredits?.zeroCredits === true ? 0 : d?.remainingPercent;
    if (!Number.isFinite(left)) throw new Error("no quota in the reply");
    // PENDING: the week starts with the next request, and resetAt only guesses its end.
    const resets = d.status !== "PENDING" && Number.isFinite(d.resetAt) ? d.resetAt : null;
    const windows = [{ id: "week", length: 168 * HOUR, pct: Math.max(0, Math.min(100, 100 - left)), resets }];
    return { provider: "qwen", source: "online", at: Date.now(), plan: typeof d.memberType === "string" ? d.memberType : null, windows };
  } catch (e) {
    return { provider: "qwen", error: e.message };
  }
}

// ---------------------------------------------------------------- main

function lock() {
  fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(LOCK);
    return true;
  } catch {
    // A lock older than ten minutes was left by a run that died.
    try {
      if (Date.now() - fs.statSync(LOCK).mtimeMs > 600e3) {
        fs.rmdirSync(LOCK);
        fs.mkdirSync(LOCK);
        return true;
      }
    } catch {}
    return false;
  }
}

async function main() {
  const started = Date.now();
  if (!lock()) {
    // Another copy is scanning: wait for it, and take its result if it was asked the same.
    for (let i = 0; i < 600 && fs.existsSync(LOCK); i++) await new Promise((r) => setTimeout(r, 250));
    const last = readJson(LAST, null);
    if (last && last.sig === SIGNATURE && Date.now() - last.at < 120e3) {
      process.stdout.write(JSON.stringify({ ...last, shared: true }));
      return;
    }
    if (!lock()) throw new Error("another scan is still running");
  }
  try {
    const state = readJson(STATE, null);
    const fresh = !isObject(state) || state.v !== VERSION || state.tz !== TZ || state.prices !== PRICE_HASH || state.accounts !== 1;
    const s = fresh ? { v: VERSION, tz: TZ, prices: PRICE_HASH, accounts: 1, files: {} } : state;
    const read = scan(s);
    const { days, hours, sessions } = aggregate(s);
    const limits = [...(AGENTS.has("claude") ? claudeLimits() : []), ...(AGENTS.has("codex") ? codexLimits(s) : [])];
    const online = (await Promise.all([AGENTS.has("claude") && ONLINE.has("claude") ? claudeFable(s) : null, ONLINE.has("deepseek") ? deepseek() : null, ONLINE.has("zai") ? zai() : null, ONLINE.has("qwen") ? qwen() : null])).flat();
    const node = Number(process.versions.node.split(".")[0]);
    const out = {
      v: VERSION,
      sig: SIGNATURE,
      host: os.hostname(),
      tz: TZ,
      today: dayFormat.format(new Date()),
      offset: offsetOf(TZ, Date.now()),
      node: process.versions.node,
      at: Date.now(),
      ms: 0,
      read,
      files: Object.keys(s.files).length,
      days,
      hours,
      sessions,
      limits: [...limits, ...online.filter((o) => o && !o.error && o.windows)],
      balances: online.filter((o) => o && !o.error && o.balance).map(({ who, warning, ...b }) => b),
      problems: [
        ...(node < 26 ? [`Node ${process.versions.node}; Node 26 is expected`] : []),
        ...problems.slice(0, 20),
        ...online.filter((o) => o?.error).map((o) => `${o.who ?? o.provider}: ${o.error}`),
        ...online.filter((o) => o?.warning).map((o) => `${o.who ?? o.provider}: ${o.warning}`),
      ],
    };
    out.ms = Date.now() - started;
    writeJson(STATE, s);
    writeJson(LAST, out);
    process.stdout.write(JSON.stringify(out));
  } finally {
    try {
      fs.rmdirSync(LOCK);
    } catch {}
  }
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ v: VERSION, error: e?.code ?? e?.message ?? "collector failed" }));
  process.exitCode = 1;
});
