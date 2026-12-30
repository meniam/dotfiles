import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { frontmatter, repoOf, sourcesOf, withLinks } from "../skills.mjs";

const TOOL = path.join(import.meta.dirname, "..", "skills.mjs");

// A home of its own: two library skills, all four agents, folders the library doesn't own.
function home(t) {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ms-home-")));
  t.after(() => fs.rmSync(h, { recursive: true }));
  const skill = (dir, name, more = "") => {
    fs.mkdirSync(path.join(h, dir, name), { recursive: true });
    fs.writeFileSync(path.join(h, dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}.\n---\n# ${name}\n${more}`);
  };
  skill(".agents/library/skills", "alpha");
  skill(".agents/library/skills", "beta");
  fs.writeFileSync(path.join(h, ".agents/library/skills/alpha/meta.json"), '{\n    "name": "alpha",\n    "links": [],\n    "notes": "keep [this]"\n}\n');
  for (const d of [".agents/skills", ".claude/skills", ".codex/skills", ".pi/agent/skills"]) fs.mkdirSync(path.join(h, d), { recursive: true });
  skill(".pi/agent/skills", "old");
  const config = (skills) => fs.writeFileSync(path.join(h, ".agents/library/skills.json"), JSON.stringify({ skills }));
  config({ alpha: ["universal", "claude"] });
  const raw = (...args) => spawnSync(process.execPath, [TOOL, ...args], { env: { ...process.env, HOME: h }, encoding: "utf8" });
  const run = (...args) => JSON.parse(raw(...args).stdout);
  const at = (p) => path.join(h, p);
  const goes = (p) => { try { return fs.realpathSync(at(p)); } catch { return null; } };
  const saved = () => JSON.parse(fs.readFileSync(at(".agents/library/skills.json"), "utf8")).skills;
  return { h, at, goes, run, raw, skill, config, saved };
}

test("sync makes the links skills.json asks for, and a second run changes nothing", (t) => {
  const x = home(t);
  assert.equal(x.run("sync", "--dry-run").plan.length, 2);
  assert.equal(x.goes(".claude/skills/alpha"), null);
  x.run("sync");
  assert.equal(x.goes(".agents/skills/alpha"), x.at(".agents/library/skills/alpha"));
  assert.equal(x.goes(".claude/skills/alpha"), x.at(".agents/library/skills/alpha"));
  assert.equal(fs.readlinkSync(x.at(".agents/skills/alpha")), "../library/skills/alpha");
  assert.equal(x.goes(".claude/skills/beta"), null);
  const meta = fs.readFileSync(x.at(".agents/library/skills/alpha/meta.json"), "utf8");
  assert.deepEqual(JSON.parse(meta), { name: "alpha", links: ["~/.agents/skills/alpha", "~/.claude/skills/alpha"], notes: "keep [this]" });
  const again = x.run("sync");
  assert.deepEqual([again.plan, again.meta], [[], []]);
});

test("sync removes links no longer asked for and dead ones of its own", (t) => {
  const x = home(t);
  x.run("sync");
  x.config({ alpha: ["universal"] });
  fs.symlinkSync(x.at(".agents/skills/gone"), x.at(".codex/skills/gone"));
  fs.symlinkSync("/nowhere/else", x.at(".codex/skills/not-ours"));
  x.run("sync");
  assert.equal(fs.existsSync(x.at(".claude/skills/alpha")), false);
  assert.throws(() => fs.lstatSync(x.at(".codex/skills/gone")));
  assert.ok(fs.lstatSync(x.at(".codex/skills/not-ours")));
});

test("a folder or a link elsewhere is a conflict and stays", (t) => {
  const x = home(t);
  x.skill(".claude/skills", "alpha", "mine");
  fs.symlinkSync(x.at(".pi/agent/skills/old"), x.at(".agents/skills/alpha"));
  const r = x.raw("sync", "--text");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /conflicts: 2/);
  assert.match(fs.readFileSync(x.at(".claude/skills/alpha/SKILL.md"), "utf8"), /mine/);
  assert.equal(x.goes(".agents/skills/alpha"), x.at(".pi/agent/skills/old"));
  assert.match(x.run("set", "--skill", "alpha", "--target", "claude", "--on").error, /taken/);
});

test("set links and unlinks one target and remembers it", (t) => {
  const x = home(t);
  x.run("sync");
  x.run("set", "--skill", "beta", "--target", "codex", "--on");
  assert.equal(x.goes(".codex/skills/beta"), x.at(".agents/library/skills/beta"));
  x.run("set", "--skill", "alpha", "--target", "universal", "--off");
  assert.equal(x.goes(".agents/skills/alpha"), null);
  assert.deepEqual(x.saved(), { alpha: ["claude"], beta: ["codex"] });
  assert.match(x.run("set", "--skill", "../x", "--target", "codex", "--on").error, /not a skill name/);
  assert.match(x.run("set", "--skill", "beta", "--target", "nope", "--on").error, /no target/);
});

test("trash keeps the folder, restore brings it back with its links", (t) => {
  const x = home(t);
  x.run("sync");
  const { id } = x.run("trash", "--skill", "alpha");
  assert.equal(fs.existsSync(x.at(".agents/library/skills/alpha")), false);
  assert.throws(() => fs.lstatSync(x.at(".claude/skills/alpha")));
  assert.equal(x.run("scan").trash[0].id, id);
  x.run("restore", "--id", id);
  assert.equal(x.goes(".claude/skills/alpha"), x.at(".agents/library/skills/alpha"));
  assert.deepEqual(x.run("scan").trash, []);
  assert.ok(x.run("restore", "--id", "../../.pi").error);
});

test("an agent's own folder is adopted, or trashed and put back", (t) => {
  const x = home(t);
  const { id } = x.run("trash", "--skill", "old", "--target", "pi");
  assert.equal(fs.existsSync(x.at(".pi/agent/skills/old")), false);
  x.run("restore", "--id", id);
  assert.ok(fs.lstatSync(x.at(".pi/agent/skills/old")).isDirectory());
  x.run("adopt", "--target", "pi", "--skill", "old");
  assert.equal(x.goes(".pi/agent/skills/old"), x.at(".agents/library/skills/old"));
  assert.deepEqual(x.saved().old, ["pi"]);
});

test("scan tells links, what comes through universal, strangers and doubles apart", (t) => {
  const x = home(t);
  x.run("sync");
  x.skill(".codex/skills", "alpha");
  const s = x.run("scan");
  const alpha = s.skills.find((k) => k.name === "alpha");
  assert.deepEqual(alpha.targets.universal, { want: true, state: "on", via: null });
  assert.deepEqual(alpha.targets.pi, { want: false, state: "off", via: "universal" });
  assert.deepEqual(s.foreign.map((f) => [f.target, f.name, f.inLibrary]), [["codex", "alpha", true], ["pi", "old", false]]);
  assert.deepEqual(s.dupes.map((d) => d.name), ["alpha"]);
  assert.equal(alpha.description, "About alpha.");
  // Two agents with a skill of the same name each: neither has to choose.
  x.skill(".claude/skills", "old");
  assert.deepEqual(x.run("scan").dupes.map((d) => d.name), ["alpha"]);
});

test("an agent that isn't here gets nothing", (t) => {
  const x = home(t);
  fs.rmSync(x.at(".pi"), { recursive: true });
  x.config({ alpha: ["pi"] });
  assert.deepEqual(x.run("sync").plan, []);
  assert.equal(fs.existsSync(x.at(".pi")), false);
});

test("a broken skills.json stops the work instead of dropping every link", (t) => {
  const x = home(t);
  x.run("sync");
  fs.writeFileSync(x.at(".agents/library/skills.json"), "{ oops");
  assert.match(x.run("sync").error, /not valid JSON/);
  fs.rmSync(x.at(".agents/library/skills.json"));
  assert.match(x.run("sync").error, /is missing/);
  assert.ok(x.goes(".claude/skills/alpha"));
});

test("files skips secrets and caches", (t) => {
  const x = home(t);
  fs.writeFileSync(x.at(".agents/library/skills/alpha/.env"), "KEY=1");
  fs.mkdirSync(x.at(".agents/library/skills/alpha/.venv"));
  fs.writeFileSync(x.at(".agents/library/skills/alpha/.venv/a"), "");
  assert.deepEqual(x.run("files", "--path", "~/.agents/library/skills/alpha").files.map((f) => f.name), ["SKILL.md", "meta.json"]);
});

test("frontmatter, repositories, links", () => {
  assert.equal(frontmatter('---\nname: a\ndescription: "x: \\"y\\""\n---').description, 'x: "y"');
  assert.equal(frontmatter("---\ndescription: >-\n  one\n  two\nname: b\n---").description, "one two");
  assert.deepEqual(repoOf("https://github.com/o/r.git"), ["o", "r"]);
  assert.equal(repoOf("https://example.com/o/r"), null);
  assert.equal(repoOf("https://github.com/o/r/wiki/Page"), null);
  assert.equal(sourcesOf({ url: "", path: "", ref: "", from: [{ url: "https://github.com/o/r", path: "./a/", ref: "abc" }, { url: "https://x.y", path: "", ref: "1" }] })[0].path, "a");
  assert.equal(withLinks("{}", []), null);
});
