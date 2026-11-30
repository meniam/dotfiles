// File operations behind the right-click menu: New, Rename, Cut/Copy/Paste, Duplicate,
// Move to Trash, Delete. The names and the commands are taken from cria-files-extended
// (gsydler/herdr-cria, files-extended/mods/cria-files-extended names.js and platform.js,
// Apache-2.0), Unix part only: this mod runs them on macOS and Linux, on this computer.
// The names part is pure, so node can test it.

// --- Names ---

/** Why `name` can't name an item in a folder, or null when it can. */
export function badName(name) {
  if (!name.trim()) return "Type a name";
  if (name === "." || name === "..") return `"${name}" can't be used as a name`;
  if (name.includes("/") || name.includes("\0")) return "A name can't contain /";
  return null;
}

/** Whether renaming `old` to `name`, in the same folder, changes only the letters' case. */
export const caseOnly = (old, name) => old !== name && old.toLowerCase() === name.toLowerCase();

/**
 * Why the name typed for New or Rename can't be used, or null. `old`: the name being
 * renamed, else null; `taken`: the names in the folder. A rename that changes only case
 * isn't checked against `taken`, where a disk that ignores case finds the item itself.
 */
export function nameError(name, { old = null, taken, blind = false }) {
  const bad = badName(name);
  if (bad) return bad;
  if (old !== null && (name === old || caseOnly(old, name))) return null;
  const has = blind ? [...taken].some((n) => n.toLowerCase() === name.toLowerCase()) : taken.has(name);
  return has ? `${name} already exists here` : null;
}

/**
 * `name`, or Finder's "a copy.txt", "a copy 2.txt"… when `taken` (a Set) already holds it,
 * compared regardless of case when `blind` (the disk ignores case, as macOS's does). A
 * folder or a dotfile keeps its whole name before " copy"; a copy of a copy counts on.
 */
export function freeName(name, taken, dir, blind = false) {
  const lower = blind ? new Set([...taken].map((n) => n.toLowerCase())) : null;
  const has = (n) => (blind ? lower.has(n.toLowerCase()) : taken.has(n));
  if (!has(name)) return name;
  const dot = dir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const base = stem.replace(/ copy( \d+)?$/, "");
  for (let n = 1; ; n++) {
    const next = `${base} copy${n > 1 ? ` ${n}` : ""}${ext}`;
    if (!has(next)) return next;
  }
}

export const parentOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
export const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const inside = (path, folder, blind) => {
  const [p, f] = blind ? [path.toLowerCase(), folder.toLowerCase()] : [path, folder];
  return p === f || p.startsWith(`${f}/`);
};

/**
 * Pasting `item` ({ path, dir, cut }) into the folder `dest`: "inside" when a folder would go
 * inside itself, "here" when a cut item is already in `dest` (nothing to do), else null.
 */
export function pasteProblem(item, dest, blind = false) {
  if (item.dir && inside(dest, item.path, blind)) return "inside";
  const from = parentOf(item.path);
  if (item.cut && inside(dest, from, blind) && inside(from, dest, blind)) return "here";
  return null;
}

// --- Commands, as [program, args]. A path reaches sh as an argument, never inside the script. ---

const sh = (script, ...args) => ["/bin/sh", ["-c", script, "files", ...args]];

// mv and cp replace, or put a folder inside, what is already at the destination: refuse it first.
const FREE = 'if [ -e "$2" ] || [ -L "$2" ]; then echo "$2 already exists" >&2; exit 1; fi; ';

export const commands = {
  newFile: (path) => sh('set -C; : > "$1"', path),
  newFolder: (path) => sh('mkdir -- "$1"', path),
  // A rename that only changes case finds its own item at the new name on a disk that
  // ignores case (-ef: the same file); any other item there is refused. GNU mv refuses
  // such a rename ("the same file"), so it goes through a temporary name.
  rename: (from, to) => sh('if [ "$1" -ef "$2" ]; then t="$1.rename.$$"; mv -- "$1" "$t" && mv -- "$t" "$2"; exit; fi; if [ -e "$2" ] || [ -L "$2" ]; then echo "$2 already exists" >&2; exit 1; fi; mv -- "$1" "$2"', from, to),
  move: (from, to) => sh(`${FREE}mv -- "$1" "$2"`, from, to),
  copy: (from, to) => sh(`${FREE}cp -R -- "$1" "$2"`, from, to),
  // rm -rf removes a link to a folder, not what it points to.
  remove: (path) => sh('rm -rf -- "$1"', path),
  // The names in a folder, one per line (ls -A: dotfiles too, not . and ..).
  names: (folder) => sh('ls -A -- "$1"', folder),
};

/** The command that puts `path` in the Trash, or null when this computer has none. */
export function trashCommand(platform, tools) {
  if (platform === "macos" && tools.has("trash")) return (p) => ["trash", [p]]; // macOS 15 and later
  if (platform === "linux" && tools.has("gio")) return (p) => ["gio", ["trash", "--", p]];
  return null;
}

/** The command that prints which optional programs this computer has. */
export const toolProbe = () => sh('for t in trash gio; do command -v "$t" >/dev/null 2>&1 && echo "$t"; done; true');
export const toolsFrom = (stdout) => new Set(stdout.split("\n").filter((t) => t === "trash" || t === "gio"));
