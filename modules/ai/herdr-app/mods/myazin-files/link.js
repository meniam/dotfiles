// link.js: a Cmd/Ctrl-clicked path in a terminal opens in a viewer tab, at the clicked line
// and column. Herdr resolves a relative path against the terminal's folder only, and agents
// often name files relative to somewhere else (they `cd` inside one command). So when Herdr
// finds no file, this looks in the terminal's folder, its Git root, and the folders in
// settings.links.roots with their direct subfolders. Off (settings.links.enabled = false),
// or nothing found, and the click goes on to Herdr's usual opener.
//
// A terminal on another machine (source.machine) is looked up on that machine only, through
// exec's `on`: its folder and Git root, never this computer's roots, and `~` is that
// machine's home. The file opens there too (file.on), so the editor saves it there.
import { exec, home, notify, setShared } from "herdr";
import { loadSettings } from "./settings.js";
import { DEFAULT_SETTINGS } from "./defaults.js";
import { JUMP, openMethods } from "./actions/open.js";
import { parentOf } from "./files/model.js";

// Where a path says to go, after it: `:12`, `:12:5`, `:5-12`, `#L5`, `#L5C3`, `#L5-L12`,
// `(12)`, `(12,5)` (compilers that print Windows style). Herdr reports a plain `:12:5`;
// the text keeps the rest.
const SUFFIX = /(?::\d+(?:[-:]\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|\(\d+(?:,\s?\d+)?\))$/;
const MAX_LISTED = 5;
const MAX_LINE = 10_000_000;

const expandWith = (path, base) => (path === "~" ? base : path.startsWith("~/") ? `${base}${path.slice(1)}` : path);

// A machine name exec's `on` and hc take as one value.
const goodMachine = (on) => typeof on === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.@:+-]{0,127}$/.test(on);

// Prints `<mtime> <path>` for every existing file `$raw` makes under a folder; a folder
// ending in `/*` stands for each of its subfolders. stat: GNU, then macOS.
const FIND = `raw=$1; shift
hit() { [ -f "$1" ] && printf '%s %s\\n' "$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1")" "$1"; }
for d in "$@"; do
  case $d in
    */\\*) for s in "\${d%/\\*}"/*/; do hit "$s$raw"; done ;;
    *) hit "$d/$raw" ;;
  esac
done
exit 0`;

/** @param {string} folder @param {string | null} on */
async function gitTop(folder, on) {
  try {
    const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on, timeout: 5000 });
    return result.code === 0 ? result.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

/** @param {string} path @param {string | null} on */
async function isFile(path, on) {
  try {
    return (await exec("test", ["-f", path], { on, timeout: 5000 })).code === 0;
  } catch {
    return false;
  }
}

// The home folder on the machine the terminal runs on.
/** @param {string | null} on */
async function homeOf(on) {
  if (!on) return home();
  try {
    const result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 5000 });
    const value = result.code === 0 ? result.stdout.trim() : "";
    return value.startsWith("/") ? value : null;
  } catch {
    return null;
  }
}

// The terminal's folder and its Git root first, in that order. Then the roots, the file
// changed last first: an agent names the file it just edited, not its namesake elsewhere.
/** @param {string} raw @param {string | null} cwd @param {string[]} roots @param {string | null} on @returns {Promise<string[]>} */
async function search(raw, cwd, roots, on) {
  const near = cwd ? [...new Set([cwd, await gitTop(cwd, on)].filter((d) => typeof d === "string"))] : [];
  const far = roots.flatMap((root) => [root, `${root}/*`]);
  if (!near.length && !far.length) return [];
  try {
    const result = await exec("sh", ["-c", FIND, "sh", raw, ...near, ...far], { on, timeout: 10000 });
    const hits = result.stdout.split("\n").filter(Boolean).map((line) => {
      const at = line.indexOf(" ");
      return { mtime: Number(line.slice(0, at)) || 0, path: line.slice(at + 1) };
    });
    const nearHits = hits.filter((hit) => near.some((d) => hit.path.startsWith(`${d}/`)));
    const farHits = hits.filter((hit) => !nearHits.includes(hit)).sort((a, b) => b.mtime - a.mtime);
    return [...new Set([...nearHits, ...farHits].map((hit) => hit.path))];
  } catch {
    return [];
  }
}

// The text Herdr matched, without quotes or backticks around it and trailing punctuation.
/** @param {string} raw */
const trimmed = (raw) => String(raw ?? "").trim().replace(/^[`'"(<\[]+|[`'">\],;.:]+$/g, "").replace(/\)+$/, (closing, at, text) =>
  // A `(12,5)` suffix keeps its parenthesis; a path wrapped in parentheses loses it.
  /\(\d+(?:,\s?\d+)?$/.test(text.slice(0, at)) ? ")" : "");

// The text Herdr matched, as a path to look for: trimmed, no line suffix, no leading `./`.
// `~/...` and `/...` stay whole.
/** @param {string} raw */
export function wanted(raw) {
  let path = trimmed(raw).replace(SUFFIX, "");
  while (path.startsWith("./")) path = path.slice(2);
  return path;
}

// The line and column the text names after its path, 1-based, or nulls.
/** @param {string} raw @returns {{ line: number | null, column: number | null }} */
export function position(raw) {
  const suffix = SUFFIX.exec(trimmed(raw))?.[0] ?? "";
  let m;
  const ok = (n) => (Number.isInteger(n) && n >= 1 && n <= MAX_LINE ? n : null);
  if ((m = /^:(\d+)(?::(\d+))?/.exec(suffix))) return { line: ok(Number(m[1])), column: ok(Number(m[2])) };
  if ((m = /^#L(\d+)(?:C(\d+))?/.exec(suffix))) return { line: ok(Number(m[1])), column: ok(Number(m[2])) };
  if ((m = /^\((\d+)(?:,\s?(\d+))?\)/.exec(suffix))) return { line: ok(Number(m[1])), column: ok(Number(m[2])) };
  return { line: null, column: null };
}

/** @type {import("herdr").HandleLink} */
export async function handleLink({ link, source }) {
  if (link.kind !== "file") return "pass";
  const on = source.machine ?? null;
  if (on !== null && !goodMachine(on)) return "pass";
  const { settings } = await loadSettings("myazin-files", DEFAULT_SETTINGS);
  if (!settings.links.enabled) return "pass";

  const raw = wanted(link.raw);
  /** @type {string[]} */
  let found = [];
  // Herdr resolves a path against this computer; on another machine its answer means nothing.
  if (link.path && !on) {
    if (await isFile(link.path, null)) found = [link.path];
  }
  if (!found.length && raw) {
    // `~/.config/herdr-app/settings.json` or an absolute path names one file: no search.
    if (raw === "~" || raw.startsWith("~/") || raw.startsWith("/")) {
      const base = raw.startsWith("~") ? await homeOf(on) : "";
      const path = base === null ? null : expandWith(raw, base);
      if (path && (await isFile(path, on))) found = [path];
    } else if (!(link.path && !on)) {
      /** @type {unknown[]} */
      const given = Array.isArray(settings.links.roots) ? settings.links.roots : [];
      // The roots are folders on this computer.
      const roots = on ? [] : given
        .filter((root) => typeof root === "string" && root.trim())
        .map((root) => expandWith(String(root).trim(), home()).replace(/\/+$/, ""));
      found = await search(raw, source.cwd, roots, on);
    }
  }
  if (!found.length) return "pass";

  const path = found[0];
  const top = await gitTop(parentOf(path), on);
  const root = top && path.startsWith(`${top}/`) ? top : parentOf(path);
  const where = position(link.raw);
  const line = link.line ?? where.line;
  const column = link.line ? link.column ?? where.column : where.column;
  if (line) setShared(JUMP, { path, on, line, column: column ?? null, at: Date.now() });
  Object.create(openMethods).openFile({ path, root, on });

  if (found.length > 1) {
    const others = found.slice(1, 1 + MAX_LISTED);
    const more = found.length - 1 - others.length;
    const short = (p) => (on ? p : p.replace(home(), "~"));
    notify({
      title: `Opened ${short(path)}${on ? ` on ${on}` : ""}`,
      body: `Also found:\n${others.map(short).join("\n")}${more > 0 ? `\nand ${more} more` : ""}`,
      level: "info",
    });
  }
  return "handled";
}
