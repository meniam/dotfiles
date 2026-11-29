// link.js: a Cmd/Ctrl-clicked path in a terminal opens in a viewer tab, at the clicked line.
// Herdr resolves a relative path against the terminal's folder only, and agents often name
// files relative to somewhere else (they `cd` inside one command). So when Herdr finds no
// file, this looks in the terminal's folder, its Git root, and the folders in
// settings.links.roots with their direct subfolders. Off (settings.links.enabled = false),
// or nothing found, and the click goes on to Herdr's usual opener.
import { exec, home, notify, setShared } from "herdr";
import { loadSettings } from "./settings.js";
import { DEFAULT_SETTINGS } from "./defaults.js";
import { JUMP, openMethods } from "./actions/open.js";
import { parentOf } from "./files/model.js";

// `:12`, `:12:5`, `:5-12`, `#L5`, `#L5-L12`: Herdr reports the line, the text keeps it.
const SUFFIX = /(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)$/;
const MAX_LISTED = 5;

const expand = (/** @type {string} */ path) => (path === "~" ? home() : path.startsWith("~/") ? `${home()}${path.slice(1)}` : path);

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

/** @param {string} folder */
async function gitTop(folder) {
  try {
    const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, timeout: 5000 });
    return result.code === 0 ? result.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

/** @param {string} path */
async function isFile(path) {
  try {
    return (await exec("test", ["-f", path], { timeout: 5000 })).code === 0;
  } catch {
    return false;
  }
}

// The terminal's folder and its Git root first, in that order. Then the roots, the file
// changed last first: an agent names the file it just edited, not its namesake elsewhere.
/** @param {string} raw @param {string | null} cwd @param {string[]} roots @returns {Promise<string[]>} */
async function search(raw, cwd, roots) {
  const near = cwd ? [...new Set([cwd, await gitTop(cwd)].filter((d) => typeof d === "string"))] : [];
  const far = roots.flatMap((root) => [root, `${root}/*`]);
  if (!near.length && !far.length) return [];
  try {
    const result = await exec("sh", ["-c", FIND, "sh", raw, ...near, ...far], { timeout: 10000 });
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

// The text Herdr matched, as a path to look for: no quotes or backticks around it, no
// trailing punctuation, no line suffix, no leading `./`. `~/...` and `/...` stay whole.
/** @param {string} raw */
function wanted(raw) {
  let path = String(raw ?? "").trim().replace(/^[`'"(<\[]+|[`'")>\],;.:]+$/g, "").replace(SUFFIX, "");
  while (path.startsWith("./")) path = path.slice(2);
  return path;
}

/** @type {import("herdr").HandleLink} */
export async function handleLink({ link, source }) {
  if (link.kind !== "file" || source.machine) return "pass";
  const { settings } = await loadSettings("myazin-files", DEFAULT_SETTINGS);
  if (!settings.links.enabled) return "pass";

  /** @type {string[]} */
  let found = [];
  if (link.path) {
    if (await isFile(link.path)) found = [link.path];
  } else {
    const raw = wanted(link.raw);
    // `~/.config/herdr-app/settings.json` or an absolute path names one file: no search.
    if (raw === "~" || raw.startsWith("~/") || raw.startsWith("/")) {
      const path = expand(raw);
      if (await isFile(path)) found = [path];
    } else if (raw) {
      /** @type {unknown[]} */
      const given = Array.isArray(settings.links.roots) ? settings.links.roots : [];
      const roots = given
        .filter((root) => typeof root === "string" && root.trim())
        .map((root) => expand(String(root).trim()).replace(/\/+$/, ""));
      found = await search(raw, source.cwd, roots);
    }
  }
  if (!found.length) return "pass";

  const path = found[0];
  const top = await gitTop(parentOf(path));
  const root = top && path.startsWith(`${top}/`) ? top : parentOf(path);
  if (link.line) setShared(JUMP, { path, line: link.line, at: Date.now() });
  Object.create(openMethods).openFile({ path, root, on: null });

  if (found.length > 1) {
    const others = found.slice(1, 1 + MAX_LISTED);
    const more = found.length - 1 - others.length;
    notify({
      title: `Opened ${path.replace(home(), "~")}`,
      body: `Also found:\n${others.map((p) => p.replace(home(), "~")).join("\n")}${more > 0 ? `\nand ${more} more` : ""}`,
      level: "info",
    });
  }
  return "handled";
}
