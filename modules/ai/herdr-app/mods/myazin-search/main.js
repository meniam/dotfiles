// Myazin's Search: one popup that finds anything. With nothing typed, every open tab on every
// machine, the ones that need you first, opened on the tab you were in before. A leading @
// narrows it to agents, > to Herdr's commands, / to files in this space, ~ to spaces, ? to
// what agents printed, # to pull requests, $ to Linear and GitHub issues. Enter goes there or runs it;
// Shift+Enter peeks at an agent; Cmd+Enter hands an agent a message, or a file; Tab shows all
// of a section. Esc goes back, then closes.
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  agents, appHome, closeOverlay, commands, exec, focused, hc, keys, layout, layouts, panes, props,
  openOverlay, readTextFile, run, setShared, shared, spaces, terminals, theme, themes, window as win,
} from "herdr";
import { excludeMethods, readProjectExclude } from "./exclude.js";
import { loadSettings } from "./settings.js";
import { fileIcon, followFileIcons, isLight } from "./file-icons.js";
import { ago, askOf, commandEntries, drill, FILES_EACH, FILES_SHOWN, githubRepo, message, parse, PREFIXES, previous, reveal, search, visit } from "./model.js";

// `key` is bound in keys.json by Myazin's Settings when it changes; the popup never reads it.
// files.exclude: a folder name drops that folder at any depth; a path with / drops it from the
// repository's root. What .gitignore names is out already.
const DEFAULT_SETTINGS = {
  key: "cmd-p",
  files: {
    limit: 100000,
    exclude: ["node_modules", "vendor", "__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".next", ".nuxt", ".cache", ".gradle", "Pods"],
  },
};

// files.exclude as LIST_FILES and excluded() take it: a folder name, or a path from the root
// written with a leading slash (/assets/icons). A setting's "assets/icons" means the same.
const excludeList = (value) => (Array.isArray(value) ? value : []).filter((x) => typeof x === "string")
  .map((x) => x.replace(/\/+$/g, "")).map((x) => (x.includes("/") ? `/${x.replace(/^\/+/, "")}` : x)).filter((x) => x && x !== "/" && !x.includes(","));

// The search box's entry to the exclude dialog, in > and as a chip under /.
const EXCLUDE_ENTRY = { kind: "exclude-open", id: "exclude-open", title: "Exclude folders from file search", words: "exclude ignore hide folders files search leave out" };

// Whether `path` lies in an excluded folder, the way LIST_FILES' awk decides it.
function excluded(path, names, roots) {
  const parts = path.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (names.has(parts[i]) || roots.has(parts.slice(0, i + 1).join("/"))) return true;
  }
  return false;
}
const RECENT = "myazin-search.recent";
const VIEWERS = "myazin-files.viewers";
// Tabs you were in, newest first.
// shortcut: only tabs you were in when Myazin's Search opened, or picked in it; Herdr keeps no history.
const VISITS = "myazin-search.visits";
// History lines read above each agent's screen for ? searches.
const OUTPUT_LINES = 2000;
// # asks GitHub and Linear once typing pauses this long.
const WORK_PAUSE_MS = 400;
const SHOWN = 10;
// Lists the repository's files into a file on its machine for fzf, and prints that file and how
// many lines it has. $1: the repository's root, $2: most files, $3: files.exclude joined by
// commas (a name is a folder at any depth; /a/b, with its leading slash, a folder from the root).
// Exit 1: no fzf there; exit 2: Git or the disk failed, with what they said on stderr. Every
// step is checked before the list is replaced, so a failure never leaves an empty or cut list.
// Git gives the names NUL-separated and unquoted (-z): quotes, backslashes and Cyrillic stay as
// they are. shortcut: a name with a newline in it breaks into two lines.
const FZF_PATH = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.fzf/bin:$HOME/.local/bin"';
const LIST_FILES = `${FZF_PATH}; command -v fzf >/dev/null || exit 1
f="\${TMPDIR:-/tmp}/myazin-search-$(id -u)-$(printf %s "$1" | cksum | cut -d' ' -f1).txt"
git -C "$1" -c core.quotePath=false ls-files -z --cached --others --exclude-standard > "$f.$$.z" || { rm -f "$f.$$.z"; exit 2; }
tr '\\0' '\\n' < "$f.$$.z" > "$f.$$.all" &&
awk -v ex="$3" -v max="$2" 'BEGIN { n = split(ex, e, ","); for (i = 1; i <= n; i++) if (e[i] != "") { if (substr(e[i], 1, 1) == "/") root[substr(e[i], 2)] = 1; else name[e[i]] = 1 } }
!seen[$0]++ { k = split($0, p, "/"); at = ""; for (i = 1; i < k; i++) { at = i == 1 ? p[1] : at "/" p[i]; if ((p[i] in name) || (at in root)) next } if (kept++ >= max) exit; print }' "$f.$$.all" > "$f.$$" &&
mv "$f.$$" "$f"; s=$?
rm -f "$f.$$.z" "$f.$$.all" "$f.$$"
[ "$s" -eq 0 ] || { echo "Writing the file list beside $f failed." >&2; exit 2; }
echo "$f"; wc -l < "$f" | tr -d ' '`;
// fzf's best $3 paths for $1 in the list $2, then how many matched in all. fzf says 1 for no
// match, which is fine. Exit 3: the list is gone (a cleaned TMPDIR); 4: fzf failed; 5: no room
// for fzf's answer beside the list; anything else from awk is its own failure.
const FIND_FILES = `${FZF_PATH}; [ -r "$2" ] || exit 3
t="$2.$$"; : > "$t" || exit 5
fzf --filter "$1" --scheme=path < "$2" > "$t"; s=$?
[ "$s" -le 1 ] || { rm -f "$t"; exit 4; }
awk -v n="$3" 'NR<=n{print} END{print NR}' "$t"; s=$?; rm -f "$t"; exit $s`;
const ROW_H = 32;
const HEAD_H = 26;
// The icon column: a file icon's size, and the width of every row's first column.
const ICON = 16;
const LIST_H = SHOWN * ROW_H;
// The chips under the search box, one per prefix.
const CHIPS = Object.entries(PREFIXES).map(([p, kind]) => [p, kind === "prs" ? "PRs" : kind]);

// The theme plus colours of its own. Lavender frames the search box and the chosen chip: the
// theme's accent comes from its ansi blue, too dark to read on a dark background. Typed letters
// and a file's folder look as in VS Code's quick open with GitHub's theme: its blue in bold,
// one step lighter than list.highlightForeground (#2f81f7), which looked thinner than the white
// letters beside it; and descriptionForeground.
const colors = () => {
  const t = theme();
  const light = isLight(t.background);
  // The lavender is the one every Myazin mod uses (field.js fieldBorder); the matched letters
  // take it too (title), so `hit` is gone.
  return { ...t, lavender: fieldBorder(t, true), path: light ? "#59636e" : "#7d8590" };
};

const exists = async (mod) => Boolean(await readTextFile(`${appHome()}/mods/${mod}/mod.json`).catch(() => null));

export default class MyazinSearch extends View {
  init(_props, cx) {
    // Opened as the exclude dialog (exclude.js), not as the search popup.
    if (props()?.view === "exclude") {
      this.handle = cx.focus_handle();
      followFileIcons(this, cx);
      return this.initExclude(props(), cx);
    }
    this.text = "";
    this.at = null;
    this.scroll = 0;
    this.files = null;
    this.problem = null;
    this.compose = null; // { agent, name, file? }: the input holds a message for that agent.
    this.attach = null; // { path, rel, root, on }: choosing an agent to hand this file to.
    this.machines = [];
    this.asks = {}; // { address: question } for blocked agents, read from their screens.
    this.output = null; // { address: text } once ? is typed.
    const here = focused()?.tab ?? null;
    setShared(VISITS, visit(shared(VISITS), here));
    const tabs = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
    this.last = previous(shared(VISITS), here, (id) => tabs.has(id));
    this.has = { files: false, config: false, pr: false, issue: false };
    this.prs = null; // # results: null while asked, [...], or { error }.
    this.issues = null;
    this.handle = cx.focus_handle();
    // File icons from Myazin Icons, as Myazin's Files draws them; none until the pack is read.
    followFileIcons(this, cx);
    this.input = InputState.new({ placeholder: "Search tabs, agents, files and commands" });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      this.at = this.firstPick();
      this.typed(cx);
      cx.notify();
    });
    // Submit events carry the keys flat: `shift`, and `secondary` for Cmd.
    this.input.on("submit", (e, cx) => this.submit({ shift: e.shift, platform: e.secondary }, cx));
    // The message to an agent can run to several lines: Enter adds one, Cmd+Enter sends.
    this.note = TextareaState.new({ placeholder: "Message" });
    this.note.set_auto_grow(3, 10);
    this.note.on("submit", (e, cx) => e.secondary && this.send(cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      const [config, files] = await Promise.all(["myazin-settings", "myazin-files"].map(exists));
      // # needs the panels' helpers, which their installers build.
      const built = async (path) => (await exec("test", ["-x", `${appHome()}/mods/${path}`]).catch(() => null))?.code === 0;
      // Branch Issue 3 asks Linear and GitHub through `herdr-issue`; Branch Issue 2 only Linear.
      const [pr, v3, v2] = await Promise.all([built("branch-pr/bin/herdr-pr"), built("branch-issue/bin/herdr-issue"), built("branch-issue/bin/herdr-linear")]);
      const issue = v3 ? "herdr-issue" : v2 ? "herdr-linear" : false;
      this.has = { config, files, pr, issue };
      this.hasReady = true;
      // # or $ typed before the helpers were known asks now.
      if (this.text[0] === "#" || this.text[0] === "$") this.typed(cx);
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
    cx.spawn(async (cx) => {
      const blocked = agents().filter((a) => a.status === "blocked");
      const screens = await Promise.all(blocked.map((a) => hc(["read", a.address]).catch(() => null)));
      blocked.forEach((a, i) => {
        const ask = screens[i]?.code === 0 ? askOf(screens[i].stdout) : null;
        if (ask) this.asks[a.address] = ask;
      });
      cx.notify();
    });
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("myazin-search", DEFAULT_SETTINGS);
      for (const p of problems) console.warn(`myazin-search mod.json settings: ${p}`);
      this.limit = settings.files.limit;
      this.everywhere = excludeList(settings.files.exclude);
      await this.readFiles(this.limit);
      if (this.fzf) this.findFiles(cx);
      cx.notify();
    });
  }

  // Files in this space: its repository's tracked and untracked files, without ignored ones.
  // With fzf on the space's machine the list goes to a file there and fzf searches all of it;
  // without fzf the first `limit` files are read here and ranked in JS.
  // shortcut: a folder outside git lists no files; walk it if people ask for that.
  // Returns how files are searched now, "fzf", "js" or "error", and sets this.fzf, this.files and
  // this.problem together, so a rebuild never leaves the old fzf list in use.
  async readFiles(limit) {
    const space = spaces().find((s) => s.active);
    const here = focused();
    const cwd = (here?.space === space?.id && here?.cwd) || space?.folder || null;
    const on = space?.machine ?? null;
    try {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: cwd || undefined, on });
      if (top.code !== 0) throw new Error("This space isn't in a git repository.");
      // Only Git's line end goes: a root may end in a space.
      const root = top.stdout.replace(/\r?\n$/, "");
      this.root = { root, on };
      // The settings' folders everywhere, then this project's, chosen in the exclude dialog.
      this.projectExclude = await readProjectExclude(on, root);
      this.exclude = [...(this.everywhere ?? []), ...this.projectExclude.map((x) => `/${x}`)];
      const listed = await exec("sh", ["-c", LIST_FILES, "sh", root, String(Math.max(1, limit)), (this.exclude ?? []).join(",")], { cwd: root, on }).catch(() => null);
      if (listed?.code === 2) throw new Error(listed.stderr.trim() || "Listing the files failed.");
      const [list, count] = listed?.code === 0 ? listed.stdout.trim().split("\n") : [];
      if (list && Number(count) >= 0) {
        this.fzf = { list, count: Number(count) };
        this.files = null;
        this.problem = null;
        return "fzf";
      }
      const ls = await exec("git", ["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, on });
      if (ls.code !== 0) throw new Error(ls.stderr.trim() || "git ls-files failed.");
      this.root = { root, on };
      const ex = this.exclude ?? [];
      const names = new Set(ex.filter((x) => !x.startsWith("/")));
      const roots = new Set(ex.filter((x) => x.startsWith("/")).map((x) => x.slice(1)));
      const all = [...new Set(ls.stdout.split("\0").filter(Boolean))];
      this.fzf = null;
      this.files = (ex.length ? all.filter((path) => !excluded(path, names, roots)) : all).slice(0, Math.max(1, limit));
      this.problem = null;
      return "js";
    } catch (e) {
      this.fzf = null;
      this.files = [];
      this.problem = e.message;
      return "error";
    }
  }

  // What the file rows should answer for the text typed now, or null when it shows no files.
  fileKey() {
    const { kind, q } = parse(this.text);
    if (!this.fzf || (kind && kind !== "files") || (!kind && !q)) return null;
    return `${kind ?? ""}\u0000${q}`;
  }

  // Whether the file rows on screen answer what's typed now. The last answer stays on screen
  // until the next one comes, so the list doesn't blink, but Enter waits for the right one.
  filesFresh() {
    return !this.fzf || this.found?.key === this.fileKey();
  }


  // The files fzf finds for what's typed: { key, q, paths, total }. Every new text starts a new
  // generation, so an answer for text no longer there is dropped, even when the text comes back.
  findFiles(cx, retried = false) {
    const key = this.fileKey();
    const token = (this.fileToken = (this.fileToken ?? 0) + 1);
    if (!key || this.found?.key === key) return;
    const { kind, q } = parse(this.text);
    const most = kind ? FILES_SHOWN : FILES_EACH;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", FIND_FILES, "sh", q, this.fzf.list, String(most)], { on: this.root?.on }).catch((e) => ({ code: -1, stderr: e?.message ?? "" }));
      if (token !== this.fileToken) return;
      // The list was cleaned away with TMPDIR: list the files again, once, and ask again.
      if (r.code === 3 && !retried) {
        const keep = this.picked();
        const how = await this.readFiles(this.limit ?? DEFAULT_SETTINGS.files.limit);
        if (token !== this.fileToken) return;
        this.found = null;
        // Searched by fzf again with the new list; or the files are here now, in JS, or an error.
        if (how === "fzf") this.findFiles(cx, true);
        else {
          this.reselect(keep);
          this.settle(cx);
        }
        return cx.notify();
      }
      const keep = this.picked();
      const lines = r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
      const total = lines.length ? Number(lines.pop()) : NaN;
      // An answer without its count line is broken, not empty.
      if (r.code !== 0 || !Number.isFinite(total)) {
        this.problem = r.stderr?.trim() || (r.code === 3 ? "The file list is gone." : r.code === 0 ? "fzf gave no answer." : "fzf failed.");
        this.found = { key, q, kind, paths: [], total: 0 };
      } else {
        this.problem = null;
        this.found = { key, q, kind, paths: lines, total };
      }
      this.reselect(keep);
      this.settle(cx);
      cx.notify();
    });
  }

  // The selected row as kind and id: a tab and a file may share an id.
  picked() {
    const r = this.rows()[this.at];
    return r && r.kind !== "head" ? { kind: r.kind, id: r.id } : null;
  }

  // Keeps the row that was selected when new rows arrive and sections move; else the first.
  reselect(keep) {
    const rows = this.rows();
    const at = keep ? rows.findIndex((r) => r.kind === keep.kind && r.id === keep.id) : -1;
    this.at = at >= 0 ? at : this.firstPick(rows);
  }

  // Enter or a click on a file row from an older answer waits for the answer to what's typed;
  // then it opens that file if the answer has it, else the answer's first file, else nothing.
  // It never falls through to a command or a tab.
  settle(cx) {
    const w = this.waiting;
    if (!w) return;
    if (w.key !== this.fileKey()) return (this.waiting = null);
    if (!this.filesFresh()) return;
    this.waiting = null;
    const rows = this.rows();
    const same = rows.findIndex((r) => r.kind === "file" && r.path === w.path);
    const at = same >= 0 ? same : rows.findIndex((r) => r.kind === "file");
    if (at < 0) return;
    this.at = at;
    this.go(rows[at], w.mods, cx);
  }

  // Enter and a click both come here: a file row only acts once it answers what's typed.
  choose(r, mods, cx) {
    if (r?.kind === "file" && !this.filesFresh()) {
      this.waiting = { mods, path: r.path, key: this.fileKey() };
      return;
    }
    this.go(r, mods, cx);
  }

  // What a prefix reads once it's typed, however it got there.
  typed(cx) {
    this.waiting = null;
    this.findFiles(cx);
    if (this.text[0] === "?" && !this.output) this.readOutput(cx);
    if (this.text[0] === "#") this.askWork("prs", cx);
    else if (this.text[0] === "$") this.askWork("issues", cx);
    // Leaving # or $ drops what was asked there, so a late answer or timer does nothing.
    else this.workToken = (this.workToken ?? 0) + 1;
  }

  // Every agent's screen and recent history, read once, for ? searches.
  readOutput(cx) {
    this.output = {};
    this.outputReading = true;
    cx.spawn(async (cx) => {
      const all = agents();
      const reads = await Promise.all(all.map((a) => hc(["read", a.address, "--lines", String(OUTPUT_LINES)]).catch(() => null)));
      all.forEach((a, i) => reads[i]?.code === 0 && (this.output[a.address] = reads[i].stdout));
      this.outputReading = false;
      if (this.text[0] === "?") this.at = this.firstPick();
      cx.notify();
    });
  }

  // # and $ search through Branch PR's and Branch Issue's own helpers, so their GitHub login
  // and Linear key are the ones used. Open ones while nothing's typed; any state for a search.
  askWork(kind, cx) {
    const token = (this.workToken = (this.workToken ?? 0) + 1);
    // What was typed now, not when the timer fires: by then the text may be another mode's.
    const q = this.text.slice(1).trim();
    this[kind] = null;
    // Until the helpers are known there's nothing to ask; init asks again once they are.
    if (!this.hasReady) return;
    cx.timer.after(WORK_PAUSE_MS, (cx) => {
      if (token !== this.workToken) return;
      const ask = async (mod, bin, request) => {
        // The text may have left # or $ while the remote and settings were read.
        if (token !== this.workToken) throw new Error("dropped");
        const r = await exec(`${appHome()}/mods/${mod}/bin/${bin}`, [JSON.stringify(request)], { cwd: this.root?.on ? undefined : this.root?.root });
        let data;
        try {
          data = JSON.parse(r.stdout);
        } catch {
          throw new Error(r.stderr.trim() || `${mod} didn't answer`);
        }
        if (r.code !== 0 || data.error) throw new Error(data.error || r.stderr.trim() || `${mod} failed`);
        return data.items ?? [];
      };
      const fill = (key, read) => cx.spawn(async (cx) => {
        let got;
        try {
          got = await read();
        } catch (e) {
          got = { error: e.message };
        }
        if (token !== this.workToken) return;
        const keep = this.picked();
        this[key] = got;
        this.reselect(keep);
        cx.notify();
      });
      if (kind === "prs" && this.has.pr) fill("prs", async () => {
        const repo = await this.githubRepo();
        if (!repo) throw new Error("no GitHub remote here");
        const { settings } = await loadSettings("branch-pr", { tools: { github: "gh" } });
        return ask("branch-pr", "herdr-pr", { action: "list", repo, tab: "all", state: q ? "all" : "open", search: q, cursors: {}, pageSize: 20, tools: settings.tools });
      });
      const linear = { action: "list", scope: "all", state: q ? "all" : "active", team: "", search: q, cursor: "" };
      if (kind === "issues" && this.has.issue === "herdr-linear") fill("issues", () => ask("branch-issue", "herdr-linear", linear));
      // Both trackers at once; one that isn't set up here just adds nothing.
      if (kind === "issues" && this.has.issue === "herdr-issue") fill("issues", async () => {
        const repo = await this.githubRepo();
        const tagged = (source, request) => ask("branch-issue", "herdr-issue", { source, ...request }).then((items) => items.map((i) => ({ ...i, source })));
        // Only the trackers asked count: with no GitHub remote, Linear's error must show.
        const asked = [tagged("linear", linear)];
        if (repo) asked.unshift(tagged("github", { action: "list", repo, scope: "all", state: q ? "all" : "open", milestone: "", search: q }));
        const got = await Promise.allSettled(asked);
        // GitHub's first, as before; when all fail, Linear's error, the tracker always asked.
        if (got.every((g) => g.status === "rejected")) throw got[got.length - 1].reason;
        return got.flatMap((g) => (g.status === "fulfilled" ? g.value : []));
      });
    });
  }

  // owner/name of this space's GitHub repository, from its upstream or origin remote.
  // shortcut: Branch PR also follows the branch's tracking remote; add that if a fork misses.
  async githubRepo() {
    if (this.repo !== undefined) return this.repo;
    const space = spaces().find((s) => s.active);
    const cwd = this.root?.root ?? space?.folder;
    const on = this.root?.on ?? space?.machine ?? null;
    for (const name of ["upstream", "origin"]) {
      const r = await exec("git", ["remote", "get-url", name], { cwd: cwd || undefined, on }).catch(() => null);
      const repo = r?.code === 0 ? githubRepo(r.stdout) : null;
      if (repo) return (this.repo = repo);
    }
    return (this.repo = null);
  }

  // Shows a PR or issue in its panel: the panel opens it when it sees the ask in shared state.
  // Without the panel in this layout, it opens in the browser.
  openWork(r, cx) {
    const mod = r.kind === "pr" ? "branch-pr" : "branch-issue";
    const steps = reveal(layout(), mod);
    if (!steps) return r.url && cx.open_url(r.url);
    const space = spaces().find((s) => s.active)?.id;
    // `identifier` for Branch Issue 2 (Linear only), `ref` for Branch Issue 3.
    setShared(`${mod}.open`, r.kind === "pr" ? { space, number: r.number, repo: r.repo ?? this.repo ?? null, at: Date.now() } : { space, identifier: r.identifier, ref: r.ref, at: Date.now() });
    for (const [name, args] of steps) run(name, args);
  }

  data() {
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (mine) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      mine.forEach((a) => walk(a.address));
      return n;
    };
    if (this.entriesFor !== this.has.config) this.entries = null;
    this.entriesFor = this.has.config;
    this.entries ??= commandEntries({
      commands: commands(),
      layouts: layouts(),
      themes: themes().map((t) => t.name),
      keys: keys(),
      mac: win()?.platform === "macos",
      modSettings: this.has.config,
    });
    return {
      spaces: spaces(), agents: agents(), machines: this.machines, teamOf, commands: this.root ? [...this.entries, EXCLUDE_ENTRY] : this.entries, recent: shared(RECENT) ?? [],
      files: this.fzf ? this.found?.paths ?? null : this.files, filesRanked: Boolean(this.fzf), filesTotal: this.found?.total ?? 0,
      filesCount: this.fzf?.count ?? null, asks: this.asks, last: this.last, output: this.output ?? {}, prs: this.prs, issues: this.issues,
    };
  }

  rows() {
    return search(this.data(), this.text);
  }

  firstPick(rows = this.rows()) {
    return Math.max(0, rows.findIndex((r) => r.kind !== "head"));
  }

  // The exclude dialog for this space's repository.
  openExclude() {
    if (!this.root) return;
    openOverlay({ mod: "myazin-search", kind: "dialog", width: 640, height: 0.75, props: { view: "exclude", root: this.root.root, on: this.root.on, everywhere: this.everywhere ?? [] } });
  }

  close() {
    closeOverlay(props().overlay);
  }

  setText(text) {
    this.input.set_value(text);
    this.text = text;
    this.at = this.firstPick();
    this.input.focus();
  }

  back(cx) {
    if (!this.compose && !this.attach) return this.close();
    const wasAttach = this.compose?.file && this.attach;
    this.compose = null;
    this.error = null;
    if (!wasAttach) this.attach = null;
    this.setText(wasAttach ? "@" : "");
    cx.notify();
  }

  submit(mods, cx) {
    if (this.compose) return this.send(cx);
    this.choose(this.rows()[this.at], mods, cx);
  }

  startCompose(agent, name, cx) {
    this.compose = { agent, name, file: this.attach?.path ?? null, rel: this.attach?.rel ?? null };
    this.note.set_value("");
    this.note.focus();
    cx.notify();
  }

  go(r, mods, cx) {
    if (!r || r.kind === "head") return;
    const peek = mods.shift && r.agent;
    if (mods.platform && r.url && (r.kind === "pr" || r.kind === "issue")) {
      this.close();
      return cx.open_url(r.url);
    }
    const hand = (mods.platform || this.attach) && r.agent;
    if (hand) return this.startCompose(r.agent, r.title, cx);
    if (r.kind === "file" && mods.platform) {
      this.attach = { ...this.root, path: `${this.root.root}/${r.path}`, rel: r.path };
      this.setText("@");
      return cx.notify();
    }
    this.close();
    if (peek) return run("terminal.peek", { terminal: r.agent });
    if (r.kind === "tab") {
      setShared(VISITS, visit(shared(VISITS), r.id));
      run("tab.select", { id: r.id });
    }
    else if (r.kind === "agent" || r.kind === "output") run("agent.focus", { terminal: r.agent });
    else if (r.kind === "space") run("space.select", { id: r.id });
    else if (r.kind === "new-space") run("space.new", { machine: r.machine ?? "" });
    else if (r.kind === "new-tab") run("tab.new");
    else if (r.kind === "exclude-open") this.openExclude();
    else if (r.kind === "file") this.openFile(r.path);
    else if (r.kind === "pr" || r.kind === "issue") this.openWork(r, cx);
    else if (r.kind === "command") {
      setShared(RECENT, [r.id, ...(shared(RECENT) ?? []).filter((id) => id !== r.id)].slice(0, 20));
      run(r.name, r.args);
    }
  }

  // Opens a file the way Myazin's Files does: its tab if it's open, else a kept tab of its own,
  // registered so Myazin's Files' sidebar and menus know it.
  openFile(rel) {
    const space = spaces().find((s) => s.active)?.id;
    const file = { path: `${this.root.root}/${rel}`, root: this.root.root, on: this.root.on };
    if (!space) return;
    if (!this.has.files) return run("terminal.open", { argv: ["less", file.path], folder: file.root });
    const entries = shared(VIEWERS) ?? {};
    const open = Object.values(entries).find((v) => v.space === space && v.file?.path === file.path && v.tab && panes().some((p) => p.tab === v.tab && p.mod === "myazin-files"));
    if (open) return run("tab.select", { id: open.tab });
    const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const others = panes().filter((p) => p.mod === "myazin-files").map((p) => p.tab);
    setShared(VIEWERS, { ...entries, [id]: { space, file, preview: false, tab: null, others, at: Date.now() } });
    run("tab.new", { space, name: rel.split("/").pop(), mod: "myazin-files", props: { mode: "viewer", viewer: id, space, file } });
  }

  send(cx) {
    const text = this.note.value().trim();
    if (!text || this.sending) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["send", this.compose.agent, message(text, this.compose.file)]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || "The message didn't reach the agent.");
        this.close();
      } catch (e) {
        this.error = e.message; // The box stays open, so nothing typed is lost.
      } finally {
        this.sending = false;
        cx.notify();
      }
    });
  }

  // The first column of a row, ICON wide so every title starts at the same x.
  lead(child) {
    return h_flex().w(ICON).flex_none().justify_center().child(child);
  }

  glyph(t, st) {
    if (st === "working") return this.lead(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
    return this.lead(div().text_color(t[st] ?? t.dim).child(st === "idle" ? "○" : st ? "●" : "·"));
  }

  // A file's icon from Myazin Icons, or nothing while the pack isn't there.
  fileGlyph(t, path) {
    const picture = fileIcon(this.fileIcons, path, { light: isLight(t.background) });
    return this.lead(picture ? image(picture).size(ICON) : div());
  }

  // Matched letters bold, in the lavender of a focused field (field.js fieldBorder), as Myazin
  // Files lights its filter's matches.
  title(t, text, hits, strong) {
    const base = strong ? t.foreground : t.muted;
    const lavender = fieldBorder(t, true);
    if (!hits?.length) return div().truncate().text_color(base).child(text);
    const parts = [];
    [...text].forEach((ch, i) => {
      const lit = hits.includes(i);
      if (parts.length && parts[parts.length - 1][1] === lit) parts[parts.length - 1][0] += ch;
      else parts.push([ch, lit]);
    });
    return h_flex().min_w(0).overflow_hidden().children(parts.map(([s, lit]) => div().flex_none().text_color(lit ? lavender : base).when(lit, (d) => d.font_bold()).child(s.replace(/ /g, " "))));
  }

  key(t, k) {
    const parts = k.endsWith("--") ? [...k.slice(0, -2).split("-"), "-"] : k.split("-");
    return h_flex().gap(3).flex_none().children(parts.map((p) => div().px(5).rounded(4).border_1().border_color(t.border).bg(t.raised).text_size(11).text_color(t.dim).child(p)));
  }

  row(t, r, i, on) {
    if (r.kind === "head") {
      return h_flex().px(16).pb(4).gap(6).items_end().text_size(11).font_semibold().text_color(t.dim)
        .child(r.title)
        .when(Boolean(r.machine), (el) => el.child(div().font_normal().child(`on ${r.machine}`)))
        .when(Boolean(r.more), (el) => el.child(div().font_normal().child(r.more)));
    }
    const plain = r.kind === "new-tab" || r.kind === "new-space";
    const since = ago(r.since, Date.now());
    // Tabs say only what needs you; agents (`spell`) say every state.
    const words = { blocked: "needs you", done: "finished", working: "working", idle: "idle" };
    const state = r.status === "blocked" || r.status === "done" || (r.spell && r.status) ? [words[r.status], t[r.status] ?? t.dim] : null;
    const timed = since && (r.status === "blocked" || r.status === "done") && r.kind !== "output";
    // A PR's or issue's own state: finished ones in `done`, dropped ones dim, the rest at work.
    const tone = !r.state ? null : /merged|done|complete/i.test(r.state) ? t.done : /closed|cancel|duplicate|draft|backlog/i.test(r.state) ? t.dim : t.working;
    return h_flex()
      .id(`ms-${i}`)
      .mx(6)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(12.8)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(activeFill(t)))
      .on_click((e, cx) => this.choose(r, e.modifiers ?? {}, cx))
      .child(r.kind === "exclude-open" ? this.lead(div().text_color(t.muted).child("⊘")) : plain ? this.lead(div().text_color(t.muted).child("+")) : r.kind === "file" ? this.fileGlyph(t, r.path) : r.kind === "command" ? this.lead(div()) : this.glyph(t, r.status))
      .child(div().flex_shrink_1().min_w(0).child(this.title(t, r.title, r.hits, !plain && (on || r.kind !== "command"))))
      // What runs in it, or what its agent asks, right after the name; the rest of the row is space.
      // A file's folder follows its name, as in VS Code; other rows say what runs in them there.
      .child(r.kind === "file"
        ? div().flex_1().min_w(0).truncate().text_size(12).text_color(t.path).child(r.detail ?? "")
        : div().flex_1().min_w(0).truncate().text_size(11).text_color(r.ask ? t.muted : t.dim).child(r.sub ?? ""))
      .when(Boolean(r.last), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("last")))
      .when(Boolean(state), (el) => el.child(div().flex_none().text_size(11).text_color(state[1]).child(timed ? `${state[0]} · ${since}` : state[0])))
      .when(Boolean(tone), (el) => el.child(div().flex_none().text_size(11).text_color(tone).child(r.state)))
      .when(Boolean(r.detail) && r.kind !== "file", (el) => el.child(div().flex_none().max_w(240).truncate().text_size(11).text_color(t.dim).child(r.detail)))
      .when(Boolean(r.key), (el) => el.child(this.key(t, r.key)));
  }

  list(t, rows, draw = (r, i, on) => this.row(t, r, i, on)) {
    // As Herdr's palette: each row at a fixed y, placed by its edges so rounding can't drift,
    // and scrolled only as far as keeps the selected row (and the title above it) in view.
    const tops = [];
    let y = 0;
    for (const r of rows) {
      tops.push(y);
      y += r.kind === "head" ? HEAD_H : ROW_H;
    }
    const total = y;
    const fixed = total > LIST_H;
    this.maxScroll = Math.max(0, total - LIST_H);
    const h = (i) => (rows[i].kind === "head" ? HEAD_H : ROW_H);
    if (rows[this.at]) {
      const from = this.at > 0 && rows[this.at - 1].kind === "head" ? tops[this.at - 1] : tops[this.at];
      if (from < this.scroll) this.scroll = from;
      if (tops[this.at] + ROW_H > this.scroll + LIST_H) this.scroll = tops[this.at] + ROW_H - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));
    const place = (el, i) =>
      fixed ? el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(LIST_H - (tops[i] + h(i) - this.scroll)) : el.flex_none().h(h(i));
    const visible = (i) => !fixed || (tops[i] + h(i) > this.scroll && tops[i] < this.scroll + LIST_H);
    const items = rows.map((r, i) => (visible(i) ? place(draw(r, i, i === this.at), i) : null)).filter(Boolean);
    return div()
      .id("ms-rows")
      .relative()
      .when(fixed, (el) => el.h(LIST_H).overflow_hidden())
      .on_scroll_wheel((e, cx) => {
        this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, this.maxScroll));
        while (this.at < rows.length - 1 && tops[this.at] < this.scroll) this.at++;
        while (this.at > 0 && tops[this.at] + ROW_H > this.scroll + LIST_H) this.at--;
        cx.notify();
      })
      .children(fixed ? items : [v_flex().children(items)]);
  }

  empty(t) {
    const kind = PREFIXES[this.text[0]];
    const q = this.text.slice(1).trim();
    const say =
      kind === "files" && (this.fzf ? !this.found : this.files === null) && !this.problem ? "Reading files…"
      : kind === "files" && this.problem ? this.problem
      : kind === "output" && this.outputReading ? "Reading what agents printed…"
      : (kind === "prs" || kind === "issues") && !this.hasReady ? "Looking for Branch PR and Branch Issue…"
      : kind === "prs" && !this.has.pr ? "Install Branch PR, with its helper, to search pull requests."
      : kind === "issues" && !this.has.issue ? "Install Branch Issue, with its helper, to search issues."
      : (kind === "prs" || kind === "issues") && this[kind] === null ? (kind === "prs" ? "Searching GitHub…" : "Searching Linear…")
      : (kind === "prs" || kind === "issues") && this[kind]?.error ? this[kind].error
      : (kind === "prs" || kind === "issues") ? (q ? `No ${kind === "prs" ? "pull requests" : "issues"} match "${q}".` : `No open ${kind === "prs" ? "pull requests" : "issues"}.`)
      : kind === "output" && q.length < 2 ? "Type what an agent printed: an error, a file name, a question."
      : `Nothing matches "${this.text}".`;
    return div().px(16).py(14).text_size(13).text_color(t.dim).child(say);
  }

  move(rows, step) {
    let i = this.at;
    for (let n = 0; n < Math.abs(step); n++) {
      let j = i + Math.sign(step);
      while (rows[j]?.kind === "head") j += Math.sign(step);
      if (!rows[j]) break; // Stops at the ends: wrapping jumps out of sight.
      i = j;
    }
    this.at = i;
  }

  render() {
    const t = colors();
    if (this.ex) return this.exView(t);
    const rows = this.compose ? [] : this.rows();
    // Opens on the tab you were in before, so Enter goes back; else where you are.
    if (this.at === null) {
      const back = rows.findIndex((r) => r.kind === "tab" && r.last);
      this.at = back >= 0 ? back : Math.max(0, rows.findIndex((r) => r.kind === "tab" && r.here), this.firstPick());
    }
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const chip = this.compose ? `Message to ${this.compose.name}:` : this.attach ? `Hand ${this.attach.rel} to` : null;
    const [left, right] = this.compose ? ["⌘↵ sends   ↵ new line", "Esc back"] : this.attach ? ["↵ picks the agent", "Esc back"] : this.hints(rows);
    return v_flex()
      .id("myazin-search")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") this.back(cx);
        else if (this.compose) return; // The textarea's own arrows and pages.
        else if (["down", "up", "pagedown", "pageup"].includes(k) && this.waiting) {
          // Moving after Enter means another row: the Enter still waiting is dropped.
          this.waiting = null;
          this.move(rows, { down: 1, up: -1, pagedown: SHOWN, pageup: -SHOWN }[k]);
        }
        else if (k === "down") this.move(rows, 1);
        else if (k === "up") this.move(rows, -1);
        else if (k === "pagedown") this.move(rows, SHOWN);
        else if (k === "pageup") this.move(rows, -SHOWN);
        else if (k === "tab" && drill(rows, this.at, this.text)) this.setText(drill(rows, this.at, this.text));
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .when(Boolean(this.compose), (el) => el.child(
        v_flex().gap(8).px(15).py(10).rounded(7).border(fieldLine()).border_color(fieldBorder(t, true))
          .child(h_flex().gap(10).items_center()
            .child(div().flex_1().truncate().text_size(12).text_color(t.lavender).child(chip))
            .child(div().text_size(11).text_color(t.dim).child("Esc")))
          .child(Textarea.new(this.note).w_full().text_size(12.8).text_color(t.foreground))
          .when(Boolean(this.compose?.rel), (el) => el.child(h_flex().child(
            div().px(8).py(2).rounded(6).border_1().border_color(t.border).bg(t.raised).text_size(11).text_color(t.muted).truncate().child(`File: ${this.compose.rel}`),
          ))),
      ))
      .when(!this.compose, (el) => el.child(
        h_flex().h(36).flex_none().px(15).gap(10).items_center().rounded(7).border(fieldLine()).border_color(fieldBorder(t, true))
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .when(Boolean(chip), (el) => el.child(div().flex_none().max_w(260).truncate().text_size(12).text_color(t.lavender).child(chip)))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      ))
      .when(!this.compose && !this.attach, (el) => el.child(this.chips(t)))
      .when(Boolean(this.error), (el) => el.child(div().px(16).text_size(12).text_color(t.blocked).child(this.error)))
      .when(!this.compose, (el) => el.child(rows.length ? this.list(t, rows) : this.empty(t)))
      .child(h_flex().px(16).gap(16).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(left))
        .child(div().flex_none().child(right)));
  }

  // One chip per prefix: the one typed is lit, and a click types it (or clears it).
  chips(t) {
    const on = this.text[0];
    return h_flex().px(8).flex_wrap().gap(6).children(CHIPS.map(([p, label]) =>
      // No frame; lavender when chosen (activeFill), the hover fill when pointed at.
      h_flex().id(`ms-chip-${label}`).gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
        .bg(p === on ? activeFill(t) : "#00000000")
        .hover((s) => s.bg(p === on ? activeFill(t) : t.hover))
        .on_click((_e, cx) => {
          this.setText(p === on ? "" : p + this.text.slice(PREFIXES[on] ? 1 : 0));
          this.typed(cx);
          cx.notify();
        })
        .child(div().font_semibold().text_size(11).text_color(p === on ? t.lavender : t.dim).child(p))
        .child(div().text_size(11).text_color(p === on ? t.foreground : t.muted).child(label)),
    )).when(on === "/" && Boolean(this.root), (el) => el.child(div().flex_1()).child(
      // Under /: the folders this project leaves out, and the dialog that changes them.
      h_flex().id("ms-chip-exclude").gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.raised))
        .on_click((_e, cx) => {
          this.close();
          this.openExclude();
        })
        .child(div().text_size(11).text_color(t.dim).child("⊘"))
        .child(div().text_size(11).text_color(t.muted).child(this.projectExclude?.length ? `${this.projectExclude.length} folders left out` : "exclude folders")),
    ));
  }

  // The footer: what the selected row can do.
  hints(rows) {
    const r = rows[this.at];
    const does = !r || r.kind === "head" ? []
      : r.kind === "command" ? ["↵ run"]
      : r.kind === "exclude-open" ? ["↵ open"]
      : r.kind === "file" ? ["↵ open", "⌘↵ hand to agent"]
      : r.kind === "pr" || r.kind === "issue" ? ["↵ open in its panel", "⌘↵ open link"]
      : r.agent ? ["↵ go", "⇧↵ peek", "⌘↵ message"]
      : ["↵ go"];
    if (drill(rows, this.at, this.text) && !PREFIXES[this.text[0]]) does.push("⇥ all");
    return [does.join("   "), "Esc close"];
  }
}

Object.assign(MyazinSearch.prototype, excludeMethods);
