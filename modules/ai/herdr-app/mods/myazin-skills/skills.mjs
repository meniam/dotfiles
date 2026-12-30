#!/usr/bin/env node
// skills.mjs: the skills library and its links, without Herdr. main.js runs it for the window,
// ~/.agents/bin/sync-skills for the shell and the git hook, so both follow one set of rules.
//
//   ~/.agents/library/skills/<name>/   every skill's own folder: the only place to edit one
//   ~/.agents/library/skills.json      which agents get which skill (what should be)
//   ~/.agents/skills, ~/.claude/skills, …   symlinks to the library (what is)
//
//   node skills.mjs scan                               everything the window shows
//   node skills.mjs sync [--dry-run] [--text]          makes the links match skills.json
//   node skills.mjs set --skill N --target T --on|--off
//   node skills.mjs adopt --target T --skill N         a folder in an agent's place → the library
//   node skills.mjs trash --skill N [--target T]       to ~/.agents/library/.trash, never deleted
//   node skills.mjs restore --id ID
//   node skills.mjs files --path DIR                   a skill's file names
//   node skills.mjs updates                            what changed upstream (asks GitHub by gh)
//
// Answers one JSON object; { error } and exit code 1 when it can't. A real folder, or a link
// that leads somewhere else, is reported and never replaced.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const HOME = os.homedir();
const LIB = path.join(HOME, ".agents", "library");
const SKILLS = path.join(LIB, "skills");
const CONFIG = path.join(LIB, "skills.json");
const TRASH = path.join(LIB, ".trash");
const LOCK = path.join(LIB, ".lock");
const UPDATES = path.join(HOME, ".cache", "herdr-app", "myazin-skills", "updates.json");
const PLUGINS = path.join(HOME, ".claude", "plugins", "installed_plugins.json");

// `reads`: the agent also reads that target's folder by itself, so a skill there needs no link
// of its own. Checked 2026-12-28 with Codex 0.180.0 and Pi 1.12.0.
export const TARGETS = {
  universal: { path: "~/.agents/skills" },
  claude: { path: "~/.claude/skills" },
  codex: { path: "~/.codex/skills", reads: ["universal"] },
  pi: { path: "~/.pi/agent/skills", reads: ["universal"] },
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SKIP = new Set(["node_modules", ".git", ".venv", "__pycache__", ".ruff_cache", ".DS_Store"]);
const MAX_FILES = 300;

const untilde = (p) => (p === "~" || p.startsWith("~/") ? path.join(HOME, p.slice(1)) : p);
const tilde = (p) => (p === HOME || p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const lstat = (p) => fs.lstat(p).catch(() => null);
const real = (p) => fs.realpath(p).catch(() => null);
const isDir = async (p) => (await fs.stat(p).catch(() => null))?.isDirectory() ?? false;
const isFile = async (p) => (await fs.stat(p).catch(() => null))?.isFile() ?? false;
const names = async (dir) => (await fs.readdir(dir).catch(() => [])).filter((n) => !n.startsWith(".")).sort();
const inside = (p, dir) => p === dir || p.startsWith(`${dir}/`);

async function readJson(file) {
  let text;
  try { text = await fs.readFile(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
  try { return JSON.parse(text); } catch (e) { throw new Error(`${tilde(file)} is not valid JSON: ${e.message}`); }
}

async function writeFile(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}

// ── skills.json ─────────────────────────────────────────────────────────────

export async function readConfig() {
  const raw = await readJson(CONFIG);
  if (raw !== null && !isObject(raw)) throw new Error(`${tilde(CONFIG)} must hold an object`);
  const targets = isObject(raw?.targets) ? raw.targets : TARGETS;
  for (const [id, t] of Object.entries(targets)) if (typeof t?.path !== "string") throw new Error(`${tilde(CONFIG)}: target ${id} has no path`);
  const skills = {};
  for (const [name, list] of Object.entries(isObject(raw?.skills) ? raw.skills : {})) skills[name] = Array.isArray(list) ? list.filter((id) => targets[id]) : [];
  return { targets, skills, missing: raw === null };
}

async function writeConfig({ targets, skills }) {
  const order = Object.keys(targets);
  const lines = Object.keys(skills).sort().map((n) => `    ${JSON.stringify(n)}: ${JSON.stringify(order.filter((id) => skills[n].includes(id))).replaceAll(",", ", ")}`);
  const head = Object.entries(targets).map(([id, t]) => `    ${JSON.stringify(id)}: ${JSON.stringify(t)}`);
  await writeFile(CONFIG, `{\n  "targets": {\n${head.join(",\n")}\n  },\n  "skills": {\n${lines.join(",\n")}\n  }\n}\n`);
}

// ── What's on disk ──────────────────────────────────────────────────────────

// name and description from a SKILL.md: plain, quoted or block (`>`, `|`) values.
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? "");
  const out = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    const more = [];
    while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1])) more.push(lines[++i].trim());
    if (/^[>|][+-]?$/.test(value)) value = more.join(value[0] === ">" ? " " : "\n").trim();
    else if (more.length && !/^-|^[\w-]+:/.test(more[0])) value = [value, ...more].join(" ").trim();
    if (value.length > 1 && value[0] === '"' && value.at(-1) === '"') { try { value = JSON.parse(value); } catch { value = value.slice(1, -1); } }
    else if (value.length > 1 && value[0] === "'" && value.at(-1) === "'") value = value.slice(1, -1).replaceAll("''", "'");
    out[kv[1]] = value;
  }
  return out;
}

async function describe(dir) {
  const file = path.join(dir, "SKILL.md");
  const [text, stat] = await Promise.all([fs.readFile(file, "utf8").catch(() => null), fs.stat(file).catch(() => null)]);
  if (text === null) return null;
  const f = frontmatter(text);
  return { title: f.name || path.basename(dir), description: String(f.description ?? ""), updated: stat?.mtimeMs ?? 0 };
}

// What stands at a skill's place in a target: "on" (our link), "off" (nothing), "broken" (a
// dead link), "link" (a link elsewhere) or "real" (a folder or file of its own).
async function placeState(place, skillReal) {
  const st = await lstat(place);
  if (!st) return "off";
  if (!st.isSymbolicLink()) return "real";
  const to = await real(place);
  if (!to) return "broken";
  return to === skillReal ? "on" : "link";
}

// Where a link points, whether or not that exists.
const pointsTo = async (link) => path.resolve(path.dirname(link), await fs.readlink(link));
// Links this library made, or made before the skills moved to it: safe to redo when dead.
const ours = (to) => [LIB, path.join(HOME, ".agents", "skills")].some((d) => inside(to, d));

async function librarySkills() {
  const out = [];
  for (const name of await names(SKILLS)) if (await isFile(path.join(SKILLS, name, "SKILL.md"))) out.push(name);
  return out;
}

// An agent that isn't installed (no ~/.codex) gets no folder made for it.
const installed = async (id, dir) => id === "universal" || (await isDir(dir)) || (await isDir(path.dirname(dir)));

// `change`: the caller will change links. Without skills.json nothing says which are wanted, so
// it stops there instead of taking every link away.
async function look(change = false) {
  const config = await readConfig();
  if (change && config.missing) throw new Error(`${tilde(CONFIG)} is missing: restore it first`);
  const skills = await librarySkills();
  const targets = {};
  for (const [id, t] of Object.entries(config.targets)) {
    const dir = untilde(t.path);
    targets[id] = { id, path: t.path, dir, reads: (t.reads ?? []).filter((r) => config.targets[r]), installed: await installed(id, dir) };
  }
  const states = {};
  await Promise.all(skills.map(async (name) => {
    const at = await real(path.join(SKILLS, name));
    const row = {};
    for (const t of Object.values(targets)) row[t.id] = await placeState(path.join(t.dir, name), at);
    states[name] = row;
  }));
  return { config, skills, targets, states };
}

// ── sync ────────────────────────────────────────────────────────────────────

// What sync would do: { do: "link" | "unlink" | "clean" | "conflict", skill, target, why? }.
async function planOf({ config, skills, targets, states }) {
  const plan = [];
  for (const t of Object.values(targets)) {
    if (!t.installed) continue;
    for (const skill of skills) {
      const want = config.skills[skill]?.includes(t.id) ?? false;
      const state = states[skill][t.id];
      const place = path.join(t.dir, skill);
      if (want && state === "off") plan.push({ do: "link", skill, target: t.id });
      else if (want && state === "broken") plan.push(ours(await pointsTo(place)) ? { do: "link", skill, target: t.id } : { do: "conflict", skill, target: t.id, why: "broken" });
      else if (want && state !== "on") plan.push({ do: "conflict", skill, target: t.id, why: state });
      else if (!want && state === "on") plan.push({ do: "unlink", skill, target: t.id });
    }
    for (const name of await names(t.dir)) {
      if (skills.includes(name) && config.skills[name]?.includes(t.id)) continue;
      const place = path.join(t.dir, name);
      if ((await lstat(place))?.isSymbolicLink() && !(await real(place)) && ours(await pointsTo(place))) plan.push({ do: "clean", skill: name, target: t.id });
    }
  }
  return plan;
}

async function link(target, name) {
  await fs.mkdir(target.dir, { recursive: true });
  const place = path.join(target.dir, name);
  const st = await lstat(place);
  // Only a dead link gets here; anything else is a conflict and stays.
  if (st) {
    if (!st.isSymbolicLink() || (await real(place))) throw new Error(`${tilde(place)} is taken`);
    await fs.unlink(place);
  }
  await fs.symlink(path.relative(await fs.realpath(target.dir), path.join(SKILLS, name)), place);
}

async function unlink(target, name) {
  const place = path.join(target.dir, name);
  if (!(await lstat(place))?.isSymbolicLink()) throw new Error(`${tilde(place)} is not a link`);
  await fs.unlink(place);
}

async function apply(plan, targets) {
  for (const p of plan) {
    if (p.do === "link") await link(targets[p.target], p.skill);
    else if (p.do === "unlink" || p.do === "clean") await unlink(targets[p.target], p.skill);
  }
}

// meta.json's `links` say where the skill is linked now. Only that field's text changes.
export function withLinks(text, links) {
  const m = /^([ \t]*)"links"\s*:\s*\[[^\]]*\]/m.exec(text);
  if (!m) return null;
  const list = links.length ? `[\n${links.map((l) => `${m[1]}${m[1]}${JSON.stringify(l)}`).join(",\n")}\n${m[1]}]` : "[]";
  return `${text.slice(0, m.index)}${m[1]}"links": ${list}${text.slice(m.index + m[0].length)}`;
}

async function writeLinks({ skills, targets, states }) {
  const changed = [];
  for (const name of skills) {
    const file = path.join(SKILLS, name, "meta.json");
    const text = await fs.readFile(file, "utf8").catch(() => null);
    if (text === null) continue;
    const links = Object.values(targets).filter((t) => states[name][t.id] === "on").map((t) => tilde(path.join(t.dir, name)));
    let now;
    try { now = JSON.parse(text).links; } catch { continue; }
    if (JSON.stringify(now) === JSON.stringify(links)) continue;
    const next = withLinks(text, links);
    if (next === null) continue;
    await writeFile(file, next);
    changed.push(name);
  }
  return changed;
}

async function sync({ dry = false } = {}) {
  const now = await look(true);
  const plan = await planOf(now);
  if (dry) return { plan, skills: now.skills.length };
  await apply(plan, now.targets);
  const meta = await writeLinks(await look());
  return { plan, meta, skills: now.skills.length };
}

// ── Changes from the window ─────────────────────────────────────────────────

const checkName = (name) => { if (!NAME.test(name ?? "")) throw new Error(`"${name}" is not a skill name`); return name; };
const checkTarget = (targets, id) => { if (!targets[id]) throw new Error(`There is no target "${id}"`); return targets[id]; };

async function set({ skill, target, on }) {
  const now = await look(true);
  checkName(skill);
  const t = checkTarget(now.targets, target);
  if (!now.skills.includes(skill)) throw new Error(`${skill} is not in the library`);
  const state = now.states[skill][target];
  if (on && !t.installed) throw new Error(`${t.path} has no agent here`);
  if (on && (state === "real" || state === "link")) throw new Error(`${tilde(path.join(t.dir, skill))} is taken`);
  const have = now.config.skills[skill] ?? [];
  now.config.skills[skill] = on ? [...new Set([...have, target])] : have.filter((id) => id !== target);
  // The link first: if it fails, skills.json still says what is true.
  if (on && state !== "on") await link(t, skill);
  if (!on && state === "on") await unlink(t, skill);
  await writeConfig(now.config);
  await writeLinks(await look());
  return { skill, target, on };
}

async function adopt({ skill, target }) {
  const now = await look(true);
  checkName(skill);
  const t = checkTarget(now.targets, target);
  const from = path.join(t.dir, skill);
  const st = await lstat(from);
  if (!st?.isDirectory()) throw new Error(`${tilde(from)} is not a folder of its own`);
  if (!(await isFile(path.join(from, "SKILL.md")))) throw new Error(`${tilde(from)} has no SKILL.md`);
  if (await lstat(path.join(SKILLS, skill))) throw new Error(`${skill} is already in the library`);
  await fs.mkdir(SKILLS, { recursive: true });
  await fs.rename(from, path.join(SKILLS, skill));
  await link(t, skill);
  now.config.skills[skill] = [target];
  await writeConfig(now.config);
  await writeLinks(await look());
  return { skill, target };
}

// Without `target`: a library skill and its links. With one: a folder of its own in that
// agent's place.
async function trash({ skill, target }) {
  const now = await look(true);
  checkName(skill);
  const from = target ? path.join(checkTarget(now.targets, target).dir, skill) : path.join(SKILLS, skill);
  const st = await lstat(from);
  if (!st?.isDirectory()) throw new Error(`${tilde(from)} is not a folder`);
  const id = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${skill}`;
  const box = path.join(TRASH, id);
  await fs.mkdir(TRASH, { recursive: true });
  await fs.mkdir(box);
  const record = { skill, from: tilde(from), at: Date.now(), targets: target ? null : now.config.skills[skill] ?? [] };
  await fs.writeFile(path.join(box, "record.json"), `${JSON.stringify(record, null, 2)}\n`);
  await fs.rename(from, path.join(box, skill));
  if (!target) {
    for (const t of Object.values(now.targets)) if (now.states[skill]?.[t.id] === "on") await unlink(t, skill);
    delete now.config.skills[skill];
    await writeConfig(now.config);
  }
  return { id, skill };
}

async function restore({ id }) {
  if (!/^[\w.-]+$/.test(id ?? "") || id.startsWith(".")) throw new Error("No such item in the trash");
  const box = path.join(TRASH, id);
  const record = await readJson(path.join(box, "record.json"));
  if (!record) throw new Error("No such item in the trash");
  checkName(record.skill);
  const to = untilde(record.from);
  if (await lstat(to)) throw new Error(`${record.from} is taken`);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.rename(path.join(box, record.skill), to);
  if (record.targets) {
    const { config } = await look(true);
    config.skills[record.skill] = record.targets.filter((t) => config.targets[t]);
    await writeConfig(config);
    await sync();
  }
  await fs.rm(box, { recursive: true });
  return { skill: record.skill };
}

async function trashList() {
  const out = [];
  for (const id of await names(TRASH)) {
    const r = await readJson(path.join(TRASH, id, "record.json")).catch(() => null);
    if (r) out.push({ id, ...r });
  }
  return out.sort((a, b) => b.at - a.at);
}

// ── scan ────────────────────────────────────────────────────────────────────

const metaOf = async (dir) => {
  const m = await readJson(path.join(dir, "meta.json")).catch(() => null);
  if (!isObject(m)) return null;
  const s = isObject(m.source) ? m.source : {};
  const one = (x) => ({ type: x.type ?? "", url: x.url ?? "", path: x.path ?? "", ref: x.ref ?? "", took: x.took ?? "" });
  return { ...one(s), from: Array.isArray(s.from) ? s.from.filter(isObject).map(one) : [], modified: m.modified === true, version: m.version ?? null, notes: m.notes ?? "", status: m.status ?? null };
};

async function pluginSkills() {
  const data = await readJson(PLUGINS).catch(() => null);
  const out = [];
  for (const [id, list] of Object.entries(isObject(data?.plugins) ? data.plugins : {})) {
    const installs = (Array.isArray(list) ? list : []).filter(isObject);
    const skills = new Map();
    for (const dir of new Set(installs.map((i) => i.installPath).filter(Boolean))) {
      const base = path.join(dir, "skills");
      for (const n of await names(base)) {
        const d = await describe(path.join(base, n));
        if (d && !skills.has(n)) skills.set(n, { name: n, path: tilde(path.join(base, n)), ...d });
      }
      const own = await describe(dir);
      if (own && !skills.has(own.title)) skills.set(own.title, { name: own.title, path: tilde(dir), ...own });
    }
    out.push({ id, version: installs[0]?.version ?? "", installs: installs.map((i) => ({ scope: i.scope ?? "", project: i.projectPath ? tilde(i.projectPath) : null })), skills: [...skills.values()] });
  }
  return out;
}

async function scan() {
  const started = Date.now();
  const now = await look();
  const { config, targets, states } = now;
  const skills = await Promise.all(now.skills.map(async (name) => {
    const dir = path.join(SKILLS, name);
    const [d, meta] = await Promise.all([describe(dir), metaOf(dir)]);
    const at = {};
    for (const t of Object.values(targets)) {
      at[t.id] = {
        want: config.skills[name]?.includes(t.id) ?? false,
        state: states[name][t.id],
        via: t.reads.find((r) => states[name][r] === "on") ?? null,
      };
    }
    return { name, path: tilde(dir), ...d, meta, targets: at };
  }));
  // What the agents hold besides the library.
  const foreign = [];
  for (const t of Object.values(targets)) {
    const groups = [[t.dir, await names(t.dir)], [path.join(t.dir, ".system"), await names(path.join(t.dir, ".system"))]];
    for (const [dir, list] of groups) {
      for (const name of list) {
        const place = path.join(dir, name);
        const st = await lstat(place);
        const to = await real(place);
        if (to && inside(to, await real(SKILLS) ?? SKILLS)) continue;
        const d = to ? await describe(place) : null;
        if (!d && to) continue; // Not a skill: a note, a folder of the agent's own.
        foreign.push({ target: t.id, name, path: tilde(place), kind: !to ? "broken" : st.isSymbolicLink() ? "link" : "real", system: dir !== t.dir, inLibrary: now.skills.includes(name), title: d?.title ?? name, description: d?.description ?? "", updated: d?.updated ?? 0 });
      }
    }
  }
  const plugins = await pluginSkills();
  // One name in several folders the same agent reads: it may load either. The shared folder is
  // no agent itself; Claude Code also loads its plugins' skills.
  const dupes = new Map();
  for (const t of Object.values(targets)) {
    if (t.id === "universal") continue;
    const seen = new Map();
    const add = (name, where) => seen.set(name, (seen.get(name) ?? new Set()).add(where));
    for (const id of [t.id, ...t.reads]) {
      for (const s of skills) if (s.targets[id].state === "on") add(s.name, s.path);
      for (const f of foreign) if (f.target === id && f.kind !== "broken") add(f.name, f.path);
    }
    if (t.id === "claude") for (const p of plugins) for (const s of p.skills) add(s.name, s.path);
    for (const [name, list] of seen) if (list.size > 1) dupes.set(name, new Set([...(dupes.get(name) ?? []), ...list]));
  }
  return {
    skills, foreign, plugins,
    dupes: [...dupes].map(([name, list]) => ({ name, places: [...list] })),
    targets: Object.values(targets).map(({ id, path: p, reads, installed: here }) => ({ id, path: p, reads, installed: here })),
    plan: await planOf(now),
    trash: await trashList(),
    updates: await readJson(UPDATES).catch(() => null),
    took: Date.now() - started,
  };
}

async function files({ path: given }) {
  const root = untilde(given ?? "");
  if (!(await isFile(path.join(root, "SKILL.md")))) throw new Error(`${tilde(root)} has no SKILL.md`);
  const out = [];
  const walk = async (dir) => {
    const list = (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of [...list.filter((x) => !x.isDirectory()), ...list.filter((x) => x.isDirectory())]) {
      if (out.length >= MAX_FILES) return;
      if (SKIP.has(e.name) || /^\.env(\..*)?$/.test(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push({ name: path.relative(root, full), size: (await fs.stat(full).catch(() => null))?.size ?? 0 });
    }
  };
  await walk(root);
  out.sort((a, b) => (b.name === "SKILL.md") - (a.name === "SKILL.md"));
  return { files: out, more: out.length >= MAX_FILES };
}

// ── updates ─────────────────────────────────────────────────────────────────

// "https://github.com/o/r[.git|/tree/…]" → [o, r].
// A wiki is a repository of its own that the API doesn't show.
export const repoOf = (url) => { const m = /^(?!.*\/wiki(?:\/|$))https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/.exec(url ?? ""); return m ? [m[1], m[2]] : null; };

// The GitHub places a skill came from: its one source, or each of a derived skill's.
export function sourcesOf(meta) {
  if (!meta) return [];
  return [meta, ...meta.from].filter((s) => repoOf(s.url) && s.ref).map((s) => ({ url: s.url, path: s.path.replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, ""), ref: s.ref }));
}

// Compares the tree (or file) at the recorded commit with the one at HEAD: only a change under
// the skill's own path counts, not every commit in its repository.
async function updates() {
  const wanted = [];
  for (const name of await librarySkills()) for (const s of sourcesOf(await metaOf(path.join(SKILLS, name)))) wanted.push({ skill: name, ...s });
  const found = [];
  const run = promisify(execFile);
  const parts = Array.from({ length: Math.ceil(wanted.length / 15) }, (_, i) => wanted.slice(i * 15, i * 15 + 15));
  await Promise.all(parts.map(async (part) => {
    const q = part.map((w, n) => {
      const [owner, name] = repoOf(w.url);
      const at = (rev) => JSON.stringify(`${rev}:${w.path}`);
      return `r${n}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { old: object(expression: ${at(w.ref)}) { oid } now: object(expression: ${at("HEAD")}) { oid } defaultBranchRef { target { oid } } }`;
    });
    let out;
    try { out = (await run("gh", ["api", "graphql", "-f", `query={ ${q.join(" ")} }`], { timeout: 60000, maxBuffer: 8e6 })).stdout; } catch (e) {
      // gh exits 1 when one repository is gone, with the others' answers still on stdout.
      out = e.stdout;
      if (!out?.startsWith("{")) throw new Error(e.code === "ENOENT" ? "GitHub CLI (gh) is not installed" : `gh: ${String(e.stderr || e.message).trim().split("\n").at(-1)}`);
    }
    const data = JSON.parse(out).data ?? {};
    part.forEach((w, n) => {
      const r = data[`r${n}`];
      const state = !r ? "gone" : !r.old ? "unknown" : !r.now ? "moved" : r.old.oid === r.now.oid ? "same" : "changed";
      found.push({ ...w, state, head: r?.defaultBranchRef?.target?.oid ?? null });
    });
  }));
  found.sort((a, b) => a.skill.localeCompare(b.skill));
  const result = { at: Date.now(), sources: found };
  await writeFile(UPDATES, JSON.stringify(result));
  return result;
}

// ── Running ─────────────────────────────────────────────────────────────────

// One change at a time, the window's or the shell's. A lock older than a minute was left behind.
async function locked(work) {
  await fs.mkdir(LIB, { recursive: true });
  for (let i = 0; ; i++) {
    try { await fs.mkdir(LOCK); break; } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const st = await lstat(LOCK);
      if (st && Date.now() - st.mtimeMs > 60000) { await fs.rmdir(LOCK).catch(() => {}); continue; }
      if (i > 50) throw new Error("The library is busy: another change is running");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try { return await work(); } finally { await fs.rmdir(LOCK).catch(() => {}); }
}

function argsOf(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) out._.push(a);
    else if (["--skill", "--target", "--id", "--path"].includes(a)) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = true;
  }
  return out;
}

function textOf({ plan, meta = [], skills }, dry) {
  const mark = { link: "+", unlink: "-", clean: "-", conflict: "!" };
  const lines = plan.map((p) => `${mark[p.do]} ${p.target}/${p.skill}${p.do === "conflict" ? `: ${p.why === "real" ? "a folder of its own" : p.why === "link" ? "a link elsewhere" : "a dead link"}, not replaced` : ""}`);
  const conflicts = plan.filter((p) => p.do === "conflict").length;
  return [...lines, `Skills: ${skills}; changes: ${plan.length - conflicts + meta.length}; conflicts: ${conflicts}${dry ? " (dry run)" : ""}`].join("\n");
}

async function main(argv) {
  const a = argsOf(argv);
  const [command] = a._;
  switch (command) {
    case "scan": return scan();
    case "files": return files(a);
    case "sync": {
      const dry = a["dry-run"] === true;
      const r = dry ? await sync({ dry }) : await locked(() => sync());
      if (a.text) { console.log(textOf(r, dry)); process.exitCode = r.plan.some((p) => p.do === "conflict") ? 1 : 0; return undefined; }
      return r;
    }
    case "set": if (Boolean(a.on) === Boolean(a.off)) throw new Error("set takes --on or --off"); return locked(() => set({ ...a, on: a.on === true }));
    case "adopt": return locked(() => adopt(a));
    case "trash": return locked(() => trash(a));
    case "restore": return locked(() => restore(a));
    case "updates": return updates();
    default: throw new Error(`Unknown command "${command ?? ""}"`);
  }
}

if (process.argv[1] && (await real(process.argv[1])) === (await real(new URL(import.meta.url).pathname))) {
  try {
    const out = await main(process.argv.slice(2));
    if (out !== undefined) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    if (process.argv.includes("--text")) console.error(e.message);
    else process.stdout.write(JSON.stringify({ error: e.message }));
    process.exitCode = 1;
  }
}
