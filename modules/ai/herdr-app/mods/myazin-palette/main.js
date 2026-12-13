// Myazin's Palette: one popup that finds anything. With nothing typed, every open tab on every
// machine, under its space, opened on the tab you are in. A leading @
// narrows it to agents, > to Herdr's commands, / to files in this space, ~ to spaces, ? to
// what agents printed, # to pull requests, $ to Linear and GitHub issues. Enter goes there or runs it;
// Shift+Enter peeks at an agent; Cmd+Enter hands an agent a message, or a file; Tab shows all
// of a section. Esc goes back, then closes.
import { displayNames } from "./privacy.js";
import * as fs from "fs/promises";
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { footerKey } from "./keys.js";
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, commands, exec, focused, hc, keys, layout, layouts, panes, props,
  openOverlay, readTextFile, run, setShared, shared, spaces, terminals, theme, themes, window as win,
} from "herdr";
import { excludeMethods, readProjectExclude } from "./exclude.js";
import { loadSettings } from "./settings.js";
import { fileIcon, followFileIcons, isLight } from "./file-icons.js";
import { ago, askedArgs, askOf, commandEntries, drill, FILES_EACH, FILES_SHOWN, githubRepo, message, parse, PREFIXES, previous, reveal, search, teamCounter, visit } from "./model.js";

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
const RECENT = "myazin-palette.recent";
const VIEWERS = "myazin-files.viewers";
// Tabs you were in, newest first.
// shortcut: only tabs you were in when Myazin's Palette opened, or picked in it; Herdr keeps no history.
const VISITS = "myazin-palette.visits";
// History lines read above each agent's screen for ? searches.
const OUTPUT_LINES = 2000;
// # asks GitHub and Linear once typing pauses this long.
const WORK_PAUSE_MS = 400;
const SHOWN = 10;
// Two Backspaces in an empty box within this long leave the mode.
const BACK_TWICE_MS = 600;
// Lists the repository's files into a file on its machine for fzf, and prints that file and how
// many lines it has. $1: the repository's root, $2: most files, $3: files.exclude joined by
// commas (a name is a folder at any depth; /a/b, with its leading slash, a folder from the root).
// Exit 1: no fzf there; exit 2: Git or the disk failed, with what they said on stderr. Every
// step is checked before the list is replaced, so a failure never leaves an empty or cut list.
// Git gives the names NUL-separated and unquoted (-z): quotes, backslashes and Cyrillic stay as
// they are. shortcut: a name with a newline in it breaks into two lines.
const FZF_PATH = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.fzf/bin:$HOME/.local/bin"';
const LIST_FILES = `${FZF_PATH}; command -v fzf >/dev/null || exit 1
umask 077
dir="\${TMPDIR:-/tmp}/myazin-palette-$(id -u)"
mkdir -m 700 "$dir" 2>/dev/null || {
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] && chmod 700 "$dir" || exit 2
}
f="$dir/$(printf '%s\\0%s\\0%s' "$1" "$2" "$3" | cksum | cut -d' ' -f1).txt"
tmp=$(mktemp -d "$dir/build.XXXXXXXX") || exit 2
trap 'rm -f "$tmp/z" "$tmp/all" "$tmp/list"; rmdir "$tmp"' EXIT
git -C "$1" -c core.quotePath=false ls-files -z --cached --others --exclude-standard > "$tmp/z" || exit 2
tr '\\0' '\\n' < "$tmp/z" > "$tmp/all" &&
awk -v ex="$3" -v max="$2" 'BEGIN { n = split(ex, e, ","); for (i = 1; i <= n; i++) if (e[i] != "") { if (substr(e[i], 1, 1) == "/") root[substr(e[i], 2)] = 1; else name[e[i]] = 1 } }
!seen[$0]++ { k = split($0, p, "/"); at = ""; for (i = 1; i < k; i++) { at = i == 1 ? p[1] : at "/" p[i]; if ((p[i] in name) || (at in root)) next } if (kept++ >= max) exit; print }' "$tmp/all" > "$tmp/list" &&
mv "$tmp/list" "$f"; s=$?
[ "$s" -eq 0 ] || { echo "Writing the file list beside $f failed." >&2; exit 2; }
printf '%s\\n' "$f"; wc -l < "$f" | tr -d ' '`;
// fzf's best $3 paths for $1 in the list $2, then how many matched in all. fzf says 1 for no
// match, which is fine. Exit 3: the list is gone (a cleaned TMPDIR); 4: fzf failed; 5: no room
// for fzf's answer beside the list; anything else from awk is its own failure.
const FIND_FILES = `${FZF_PATH}; [ -r "$2" ] || exit 3
t=$(mktemp "$2.XXXXXXXX") || exit 5
fzf --filter "$1" --scheme=path < "$2" > "$t"; s=$?
[ "$s" -le 1 ] || { rm -f "$t"; exit 4; }
awk -v n="$3" 'NR<=n{print} END{print NR}' "$t"; s=$?; rm -f "$t"; exit $s`;
const ROW_H = 32;
const HEAD_H = 26;
// A space's heading over its tabs: its letter on its color, as in the sidebar.
const SPACE_H = 32;
const heightOf = (r) => (r.group ? SPACE_H : r.kind === "head" ? HEAD_H : ROW_H);
// The space colors as myazin-menu stores them in shared "space.colors" (myazin-sidebar folders.js).
const AVATAR_COLORS = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const colorFill = (color, t) => (!color ? t.dim : color.startsWith("#") ? color : AVATAR_COLORS[color] ?? t[color] ?? t.dim);
// The icon column: a file icon's size, and the width of every row's first column.
const ICON = 16;
const LIST_H = SHOWN * ROW_H;
// The chips under the search box, one per prefix.
const CHIPS = Object.entries(PREFIXES).map(([p, kind]) => [p, kind === "prs" ? "PRs" : kind[0].toUpperCase() + kind.slice(1)]);
// Each chip's prefix, the character that types its mode, drawn as an icon.
const CHIP_ICONS = { "!": "bang", "@": "at", ">": "gt", "/": "slash", "~": "tilde", "?": "question", "#": "hash", "$": "dollar" };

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

// A command's icon: by the group a mod's entry names, else by what the command acts on.
const GROUP_ICONS = { Tabs: "tab", Files: "folder", Agent: "agent", Sentry: "bug", Settings: "settings" };
const NOUN_ICONS = { tab: "tab", pane: "pane", space: "layers", agent: "agent", terminal: "terminal", layout: "layout", window: "monitor", app: "monitor" };
const commandIcon = (r) => {
  const name = r.name === "app.theme" ? "theme" : r.name === "app.settings" ? "settings"
    : GROUP_ICONS[r.detail] ?? NOUN_ICONS[r.name.split(".")[0]] ?? "command";
  return `mods/myazin-palette/icons/cmd-${name}.svg`;
};

// The popup's fill: the layout's own canvas color (the theme's background), not Herdr's grey
// popover, at 98%, so the window shows a little through it. A layout may store these with
// alpha ("#14191ed9"); the hue is what counts here.
const hue = (color) => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color ?? "") ? color.slice(0, 7) : null);
// Lifted a little in lightness, keeping the theme's hue and saturation (mixing in white
// greys a dark blue toward brown), so the popup stands off the terminal under it.
const LIFT = 0;
function lighten(hex, k) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : max === r ? ((((g - b) / d) % 6) + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const L = Math.min(1, l + k), c = (1 - Math.abs(2 * L - 1)) * s, x = c * (1 - Math.abs((h % 2) - 1)), m = L - c / 2;
  const [R, G, B] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return `#${[R, G, B].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}
const glass = (t) => {
  const base = hue(t.canvas) ?? hue(t.background);
  return base ? `${lighten(base, LIFT)}fa` : t.popover;
};

const exists = async (mod) => Boolean(await readTextFile(`${appHome()}/mods/${mod}/mod.json`).catch(() => null));

export default class MyazinPalette extends View {
  init(_props, cx) {
    // Opened as the exclude dialog (exclude.js), not as the search popup.
    if (props()?.view === "exclude") {
      this.handle = cx.focus_handle();
      if (!checking()) followFileIcons(this, cx);
      return this.initExclude(props(), cx);
    }
    this.text = ""; // The mode's prefix and what's typed: what parse() and search() read.
    this.mode = ""; // A prefix from PREFIXES, or "" for everything. The box holds only the query.
    this.at = null;
    this.scroll = 0;
    this.files = null;
    this.problem = null;
    this.compose = null; // { agent, name, file? }: the input holds a message for that agent.
    this.attach = null; // { path, rel, root, on }: choosing an agent to hand this file to.
    this.asking = null; // A command row whose value the box asks for (model.js ASKED).
    this.extra = []; // Entries from mods' mod.json `palette` lists and palette.json.
    this.mods = []; // Installed mods' folder names: whose `<mod>.<command>` entries run.
    this.machines = [];
    this.asks = {}; // { address: question } for blocked agents, read from their screens.
    this.output = null; // { address: text } once ? is typed.
    const here = focused()?.tab ?? null;
    setShared(VISITS, visit(shared(VISITS), here));
    const tabs = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
    this.last = previous(shared(VISITS), here, (id) => tabs.has(id));
    this.has = { files: false, pr: false, issue: false };
    this.prs = null; // # results: null while asked, [...], or { error }.
    this.issues = null;
    this.handle = cx.focus_handle();
    // File icons from Myazin Icons, as Myazin's Files draws them; none until the pack is read.
    if (!checking()) followFileIcons(this, cx);
    this.input = InputState.new({ placeholder: "Search tabs, agents, files and commands" });
    this.input.on("change", (_e, cx) => {
      // A prefix typed first switches the mode and leaves the box; ! goes back to everything.
      let value = this.input.value();
      const first = value[0];
      if (first === "!" || PREFIXES[first]) {
        this.mode = first === "!" ? "" : first;
        value = value.slice(1);
        this.input.set_value(value);
      }
      this.text = this.mode + value;
      this.at = this.firstPick();
      this.typed(cx);
      cx.notify();
    });
    // Submit events carry the keys flat: `shift`, and `secondary` for Cmd.
    this.input.on("submit", (e, cx) => this.submit({ shift: e.shift, platform: e.secondary }, cx));
    // The message to an agent can run to several lines: Enter adds one, Cmd+Enter sends.
    this.argInput = InputState.new({ placeholder: "Value, or {\"name\": value, …}" });
    this.argInput.on("change", (_e, cx) => {
      this.error = null;
      cx.notify();
    });
    this.argInput.on("submit", (_e, cx) => this.runAsked(cx));
    this.note = TextareaState.new({ placeholder: "Message" });
    this.note.set_auto_grow(3, 10);
    this.note.on("submit", (e, cx) => e.secondary && this.send(cx));
    this.input.focus();
    if (checking()) return;
    cx.timer.after(600, () => !this.asking && this.input.focus());
    cx.spawn(async (cx) => {
      const files = await exists("myazin-files");
      // # needs the panels' helpers, which their installers build.
      const built = async (path) => (await exec("test", ["-x", `${appHome()}/mods/${path}`]).catch(() => null))?.code === 0;
      // Branch Issue 3 asks Linear and GitHub through `herdr-issue`; Branch Issue 2 only Linear.
      const [pr, v3, v2] = await Promise.all([built("branch-pr/bin/herdr-pr"), built("branch-issue/bin/herdr-issue"), built("branch-issue/bin/herdr-linear")]);
      const issue = v3 ? "herdr-issue" : v2 ? "herdr-linear" : false;
      this.has = { files, pr, issue };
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
      await this.readEntries();
      this.entries = null;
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
      const { settings, problems } = await loadSettings("myazin-palette", DEFAULT_SETTINGS);
      for (const p of problems) console.warn(`myazin-palette mod.json settings: ${p}`);
      this.limit = settings.files.limit;
      this.everywhere = excludeList(settings.files.exclude);
      await this.readFiles(this.limit);
      if (this.fzf) this.findFiles(cx);
      cx.notify();
    });
  }

  // What mods add to the command palette through their mod.json `palette` list, read anew on
  // each open as Herdr's palette does, then the person's own list in palette.json.
  async readEntries() {
    const home = appHome();
    let names = [];
    try {
      names = (await fs.readdir(`${home}/mods`)).sort();
    } catch {}
    const extra = [];
    const mods = [];
    for (const name of names) {
      let manifest;
      try {
        manifest = JSON.parse((await readTextFile(`${home}/mods/${name}/mod.json`)) ?? "null");
      } catch {
        continue; // A broken mod.json: Herdr shows that mod's problem itself.
      }
      if (!manifest) continue;
      mods.push(name);
      if (Array.isArray(manifest.palette)) extra.push(...manifest.palette);
    }
    try {
      const own = JSON.parse((await readTextFile(`${home}/palette.json`)) ?? "[]");
      if (Array.isArray(own)) extra.push(...own);
    } catch (e) {
      console.warn(`myazin-palette palette.json: ${e.message}`);
    }
    this.extra = extra;
    this.mods = mods;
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
    let countTeam;
    const teamOf = (mine) => {
      if (!mine.length) return 0;
      countTeam ??= teamCounter(terminals());
      return countTeam(mine);
    };
    this.entries ??= commandEntries({
      commands: commands(),
      layouts: layouts(),
      themes: themes().map((t) => t.name),
      keys: keys(),
      mac: win()?.platform === "macos",
      extra: this.extra,
      mods: this.mods,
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
    openOverlay({ mod: "myazin-palette", kind: "dialog", width: 640, height: 0.75, props: { view: "exclude", root: this.root.root, on: this.root.on, everywhere: this.everywhere ?? [] } });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Text as the modes spell it ("/src"): the prefix becomes the mode, the rest goes in the box.
  setText(text) {
    this.mode = PREFIXES[text[0]] ? text[0] : "";
    this.input.set_value(this.mode ? text.slice(1) : text);
    this.text = text;
    this.at = this.firstPick();
    this.input.focus();
  }

  back(cx) {
    if (this.asking) {
      this.asking = null;
      this.error = null;
      this.input.focus();
      return cx.notify();
    }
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

  // A command that needs a value asks for it in the box; the search text waits behind it.
  startAsk(r, cx) {
    this.asking = r;
    this.error = null;
    this.argInput.set_value("");
    this.argInput.focus();
    cx.notify();
  }

  runAsked(cx) {
    const r = this.asking;
    if (!r) return;
    const { args, error } = askedArgs(r.spec, this.argInput.value());
    if (error) {
      this.error = error;
      return cx.notify();
    }
    this.close();
    setShared(RECENT, [r.id, ...(shared(RECENT) ?? []).filter((id) => id !== r.id)].slice(0, 20));
    run(r.name, args);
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
    if (r.kind === "command" && r.spec) return this.startAsk(r, cx);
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

  // Only the drawn row gets aliases. Clicks and keyboard actions keep the source.
  row(t, source, i, on) {
    const names = this.names;
    let r = source;
    if (names.hidden) {
      const machine = names.name(r.machine);
      if (r.kind === "space") r = { ...r, title: names.name(r.title), branch: names.branch(r.branch), machine, hits: [] };
      else if (r.kind === "new-space" && machine) r = { ...r, title: `New space on ${machine}`, machine, hits: [] };
      else if (r.kind === "tab" || r.kind === "agent") {
        const space = names.name(r.space ?? r.detail);
        r = { ...r, title: names.tab(r.title, r.program?.name), space, detail: space, ask: false, sub: r.ask ? "" : r.sub, hits: [] };
      } else if (r.kind === "output") r = { ...r, detail: names.name(r.detail) };
      else if (r.kind === "head" && machine) r = { ...r, machine };
    }
    if (r.group) {
      const color = (shared("space.colors") ?? {})[r.id] ?? "ansi6";
      // As the sidebar's spaces list: the name, its branch quietly beside it, its state on the right.
      return h_flex().id(`mp-${i}`).mx(6).px(10).gap(10).items_center().rounded(7).cursor_pointer()
        .text_size(12.8).text_color(t.foreground)
        .when(on, (el) => el.bg(activeFill(t)))
        .hover((s) => s.bg(activeFill(t)))
        .on_click((e, cx) => this.choose(source, e.modifiers ?? {}, cx))
        .child(this.lead(h_flex().size(16).rounded(4).bg(colorFill(color, t)).items_center().justify_center()
          .text_size(10).font_bold().text_color("#ffffff").child([...r.title][0]?.toUpperCase() ?? "?")))
        .child(div().flex_none().max_w(320).child(this.title(t, r.title, r.hits, true)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(r.branch ?? ""))
        .when(Boolean(r.machine), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.machine)))
        .when(r.status === "working" || r.status === "blocked" || r.status === "done", (el) => el.child(this.statusMark(t, r.status)));
    }
    if (r.kind === "head") {
      return h_flex().px(16).pb(4).gap(6).items_end().text_size(11).font_semibold().text_color(t.dim)
        .child(r.title)
        .when(Boolean(r.machine), (el) => el.child(div().font_normal().child(`on ${r.machine}`)))
        .when(Boolean(r.more), (el) => el.child(div().font_normal().child(r.more)));
    }
    if (r.agent && r.program && r.kind !== "output") return this.agentRow(t, r, i, on, source);
    const plain = r.kind === "new-tab" || r.kind === "new-space";
    const since = ago(r.since, Date.now());
    // Tabs say only what needs you; agents (`spell`) say every state.
    const words = { blocked: "needs you", done: "finished", working: "working", idle: "idle" };
    const state = r.status === "blocked" || r.status === "done" || (r.spell && r.status) ? [words[r.status], t[r.status] ?? t.dim] : null;
    const timed = since && (r.status === "blocked" || r.status === "done") && r.kind !== "output";
    // A PR's or issue's own state: finished ones in `done`, dropped ones dim, the rest at work.
    const tone = !r.state ? null : /merged|done|complete/i.test(r.state) ? t.done : /closed|cancel|duplicate|draft|backlog/i.test(r.state) ? t.dim : t.working;
    return h_flex()
      .id(`mp-${i}`)
      .mx(6)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(12.8)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(activeFill(t)))
      .on_click((e, cx) => this.choose(source, e.modifiers ?? {}, cx))
      .child(r.kind === "exclude-open" ? this.lead(div().text_color(t.muted).child("⊘")) : plain ? this.lead(div().text_color(t.muted).child("+")) : r.kind === "file" ? this.fileGlyph(t, r.path) : r.kind === "command" ? this.lead(svg(commandIcon(r)).size(14).text_color(on ? t.foreground : t.dim)) : this.glyph(t, r.status))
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

  // A tab or agent with an agent in it, as the sidebar's Agents list draws one: the program's
  // icon, the name, the space quietly after it (or what the agent asks), its state on the right.
  agentRow(t, r, i, on, source) {
    const p = r.program;
    const pic = !p.icon ? div() : p.tint ? svg(p.icon).size(ICON).text_color(t.foreground) : image(p.icon).size(ICON);
    // How long it has been in its state, as the sidebar counts it.
    const since = ago(r.since, Date.now());
    const after = r.ask ? [r.sub, t.muted] : [r.space ?? r.detail ?? "", t.dim];
    return h_flex()
      .id(`mp-${i}`)
      .mx(6)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(12.8)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(activeFill(t)))
      .on_click((e, cx) => this.choose(source, e.modifiers ?? {}, cx))
      .child(this.lead(pic))
      .child(div().flex_shrink_1().min_w(0).child(this.title(t, r.title, r.hits, on || r.status !== "idle")))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(after[1]).child(after[0]))
      .when(Boolean(r.last), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("last")))
      .when(Boolean(since), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(since)))
      .child(this.statusMark(t, r.status));
  }

  // An agent's state as the sidebar marks it: a spinner, "Needs you", a check, an idle ring.
  statusMark(t, st) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (st === "blocked") {
      return h_flex().flex_none().px(6).h(18).rounded(4).bg(`${t.blocked}26`).items_center()
        .text_size(10).font_semibold().text_color(t.blocked).child("Needs you");
    }
    if (st === "done") return div().flex_none().w(14).text_size(12).text_color(t.done).child("✓");
    return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  }

  list(t, rows, draw = (r, i, on) => this.row(t, r, i, on)) {
    // As Herdr's palette: each row at a fixed y, placed by its edges so rounding can't drift,
    // and scrolled only as far as keeps the selected row (and the title above it) in view.
    const tops = [];
    let y = 0;
    for (const r of rows) {
      tops.push(y);
      y += heightOf(r);
    }
    const total = y;
    const fixed = total > LIST_H;
    this.maxScroll = Math.max(0, total - LIST_H);
    const h = (i) => heightOf(rows[i]);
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
      .id("mp-rows")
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

  // The first row of the section after (1) or before (-1) the selected row's; stays at the ends.
  jump(rows, step) {
    // A space's own row is its group's first row; a plain heading leads to the row under it.
    const starts = rows.flatMap((r, i) => (r.group ? [i] : r.kind === "head" && rows[i + 1] ? [i + 1] : []));
    const mine = starts.filter((s) => s <= this.at).length - 1;
    const to = starts[mine + step];
    if (to !== undefined) this.at = to;
  }

  render() {
    this.names = displayNames();
    const t = colors();
    if (this.ex) return this.exView(t);
    const ask = this.asking;
    const rows = this.compose || ask ? [] : this.rows();
    // Opens on the tab you are in, the current agent; the one before it is marked "last".
    if (this.at === null) {
      const tab = rows.findIndex((r) => r.kind === "tab" && r.here);
      const space = rows.findIndex((r) => r.kind === "space" && r.here);
      this.at = tab >= 0 ? tab : space >= 0 ? space : this.firstPick();
    }
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const chip = this.compose ? `Message to ${this.names.tab(this.compose.name)}:` : ask ? `${ask.title.replace(/…$/, "")} ›` : this.attach ? `Hand ${this.attach.rel} to`
      : this.mode ? `${CHIPS.find(([p]) => p === this.mode)[1]} ›` : null;
    return v_flex()
      .id("myazin-palette")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      // Its own frame (mod.json overlay frame "none"), so the popover can let the window show
      // through. Herdr has no blur for what's under a popup; the window's own is behind it all.
      .bg(glass(t))
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .shadow_xl()
      .on_key_down((e, cx) => {
        // ctrl-n and ctrl-p move a row as in a shell; ctrl with j/k or the arrows moves a page.
        // They reach the mod while keys.json leaves them free.
        const k = { "ctrl-n": "down", "ctrl-p": "up", "ctrl-j": "pagedown", "ctrl-down": "pagedown", "ctrl-k": "pageup", "ctrl-up": "pageup" }[e.keystroke] ?? e.key;
        // Backspace twice in an empty box leaves the mode, as ! does. A held key, clearing the
        // query, doesn't count, so holding it down never drops the mode.
        if (k === "backspace" && !e.is_held && this.mode && !this.compose && !ask && !this.attach && !this.input.value()) {
          const now = Date.now();
          if (now - (this.backAt ?? 0) < BACK_TWICE_MS) {
            this.backAt = 0;
            this.setText("");
            this.typed(cx);
            cx.notify();
          } else this.backAt = now;
          return;
        }
        if (k === "escape") this.back(cx);
        else if (this.compose || ask) return; // The textarea's own arrows and pages; the value field's.
        else if (["down", "up", "pagedown", "pageup"].includes(k) && this.waiting) {
          // Moving after Enter means another row: the Enter still waiting is dropped.
          this.waiting = null;
          this.move(rows, { down: 1, up: -1, pagedown: SHOWN, pageup: -SHOWN }[k]);
        }
        // shift or ctrl-shift with an arrow, or ctrl-shift with j/k, jumps to the first row of the
        // next or previous section.
        else if (["shift-down", "ctrl-shift-down", "ctrl-shift-j"].includes(e.keystroke)) this.jump(rows, 1);
        else if (["shift-up", "ctrl-shift-up", "ctrl-shift-k"].includes(e.keystroke)) this.jump(rows, -1);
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
          .child(Input.new(ask ? this.argInput : this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      ))
      .when(!this.compose && !this.attach && !ask, (el) => el.child(this.chips(t)))
      // What the command takes, then what it does: Herdr's own words for both.
      .when(Boolean(ask), (el) => el.child(v_flex().px(16).gap(4).text_size(12)
        .child(div().text_color(t.muted).child(`${ask.name}: ${ask.spec.map((a) => (a.required ? a.name : `${a.name} (optional)`)).join(", ")}`))
        .child(div().text_color(t.dim).child(ask.about ?? ""))))
      .when(Boolean(this.error), (el) => el.child(div().px(16).text_size(12).text_color(t.blocked).child(this.error)))
      .when(!this.compose && !ask, (el) => el.child(rows.length ? this.list(t, rows) : this.empty(t)))
      .child(h_flex().flex_none().gap(14).flex_wrap().items_center().pt(8).border_t_1().border_color(t.border)
        .children(this.hints(rows).map(([keys, label, click], i) => footerKey(t, keys, label, click, `mp-key-${i}`)))
        .when(!this.compose && !ask, (el) => el.child(div().flex_1()).child(div().flex_none().text_size(12).text_color(t.dim).child(this.countLabel(rows)))));
  }

  // How many rows answer what's typed, on the footer's right: headings, a space over its tabs
  // and the New rows don't count. Files fzf found beyond what's shown say so: "60 of 1204".
  countLabel(rows) {
    const n = rows.filter((r) => r.kind !== "head" && !r.heading && r.kind !== "new-tab" && r.kind !== "new-space" && r.kind !== "exclude-open").length;
    const total = this.mode === "/" && this.fzf ? this.found?.total ?? n : n;
    return total > n ? `${n} of ${total}` : `${n} found`;
  }

  // One chip per prefix: the one typed is lit, and a click types it (or clears it).
  // "! all" first: everything, lit while no mode is on; a click on it leaves the mode.
  chips(t) {
    const on = PREFIXES[this.text[0]] ? this.text[0] : "!";
    const query = this.text.slice(on === "!" ? 0 : 1);
    return h_flex().px(8).flex_wrap().gap(6).children([["!", "All"], ...CHIPS].map(([p, label]) =>
      // No frame; lavender when chosen (activeFill), the hover fill when pointed at.
      h_flex().id(`mp-chip-${label}`).gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
        .bg(p === on ? activeFill(t) : "#00000000")
        .hover((s) => s.bg(p === on ? activeFill(t) : t.hover))
        .on_click((_e, cx) => {
          // The chosen one again, or "!": back to everything; the query stays.
          this.setText(p === on || p === "!" ? query : p + query);
          this.typed(cx);
          cx.notify();
        })
        .child(svg(`mods/myazin-palette/icons/prefix-${CHIP_ICONS[p]}.svg`).size(12).flex_none().text_color(p === on ? t.lavender : t.dim))
        .child(div().text_size(11).text_color(p === on ? t.foreground : t.muted).child(label)),
    )).when(on === "/" && Boolean(this.root), (el) => el.child(div().flex_1()).child(
      // Under /: the folders this project leaves out, and the dialog that changes them.
      h_flex().id("mp-chip-exclude").gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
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
    const back = ["esc", "back", (cx) => this.back(cx)];
    if (this.compose) return [["cmd-enter", "send", (cx) => this.send(cx)], ["enter", "new line"], back].map(([k, ...rest]) => [[k], ...rest]);
    if (this.asking) return [[["enter"], "run", (cx) => this.runAsked(cx)], [["esc"], "back", (cx) => this.back(cx)]];
    const r = rows[this.at];
    const act = (mods) => (cx) => this.submit(mods, cx);
    const enter = (label) => [["enter"], label, act({})];
    const does = !r || r.kind === "head" ? []
      : r.kind === "command" ? [enter(r.spec ? "fill in" : "run")]
      : r.kind === "exclude-open" ? [enter("open")]
      : r.kind === "file" ? [enter("open"), [["cmd-enter"], "hand to agent", act({ platform: true })]]
      : r.kind === "pr" || r.kind === "issue" ? [enter("open in its panel"), [["cmd-enter"], "open link", act({ platform: true })]]
      : this.attach && r.agent ? [enter("pick the agent")]
      : r.agent ? [enter("go"), [["shift-enter"], "peek", act({ shift: true })], [["cmd-enter"], "message", act({ platform: true })]]
      : [enter("go")];
    const all = drill(rows, this.at, this.text);
    if (all && !PREFIXES[this.text[0]]) does.push([["tab"], "all", (cx) => (this.setText(all), cx.notify())]);
    // ! first: in a mode it's the way back to everything.
    const everything = this.mode && !this.attach ? [[["!"], "all", (cx) => (this.setText(this.text.slice(1)), this.typed(cx), cx.notify())]] : [];
    const moves = rows.length ? [[["↑", "↓"], "choose", null]] : [];
    return [...everything, ...moves, ...does, [["esc"], this.attach ? "back" : "close", (cx) => this.back(cx)]];
  }

}

Object.assign(MyazinPalette.prototype, excludeMethods);
