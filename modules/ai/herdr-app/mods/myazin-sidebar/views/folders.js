// Folders and machine looks, shared by the spaces list and its popups (views/popups.js).
// Idea from falcon-sidebar (HugoFMiranda/herdr-falconherd), code our own.
//   Folders live in shared "myazin-sidebar.folders", which Herdr keeps across restarts:
//   { [machine key]: { list: [{ id, name, color, folded, start, rules }], of: { spaceId: folderId | "" } } }.
//   The machine key is "" for this computer. `of` says where a space was put ("" is out of any
//   folder); a space not in `of` goes to the folder whose rules reach deepest into where it works.
//   Machine colors live in shared "myazin-sidebar.machine-colors": { [machine key]: color }.
//   Popups only ask (shared "myazin-sidebar.ask"); the list does the work, since a popup's work
//   ends when it closes.
import { shared, setShared } from "herdr";

export const FOLDERS = "myazin-sidebar.folders";
export const MACHINE_COLORS_KEY = "myazin-sidebar.machine-colors";
export const ASK = "myazin-sidebar.ask"; // { action, machine, folder?, at }

// What a stored color name looks like (the same in every mod that draws space avatars).
export const AVATAR_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};
// A stored color as paint: a #hex as it is, a palette name through AVATAR_COLORS, else the theme's.
export function colorFill(color, t) {
  if (!color) return t.dim;
  return color.startsWith("#") ? color : (AVATAR_COLORS[color] ?? t[color] ?? t.dim);
}

// The color grid of the space menu (myazin-menu SPACE_COLORS): eight hues by three shades, a
// column keeps its hue, the middle line is lighter, the last deeper. Change both together.
export const COLOR_GRID = [
  ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1", "#d9a52b", "#e05252"],
  ["#4cc4b5", "#f0a06e", "#7fa6f2", "#a89bf8", "#62c48a", "#e889b5", "#e8c05a", "#ec7b7b"],
  ["#157a70", "#b0562c", "#2f5fbf", "#5b47c9", "#2a7a48", "#a83c72", "#9a7419", "#a13636"],
];
export const MACHINE_PALETTE = ["#14b8a6", "#f59e0b", "#f43f5e", "#84cc16", "#06b6d4", "#f97316", "#ec4899", "#10b981"];

export const keyOf = (machine) => machine ?? "";

// A machine's color: picked in its menu, else (another machine) one from its name, else none.
export function machineColor(machine, colors = shared(MACHINE_COLORS_KEY) ?? {}) {
  const picked = colors[keyOf(machine)];
  if (picked) return picked;
  if (!machine) return null;
  let h = 2166136261; // FNV-1a
  for (const ch of machine) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return MACHINE_PALETTE[h % MACHINE_PALETTE.length];
}

export function setMachineColor(machine, color) {
  const next = { ...(shared(MACHINE_COLORS_KEY) ?? {}) };
  if (color) next[keyOf(machine)] = color;
  else delete next[keyOf(machine)];
  setShared(MACHINE_COLORS_KEY, next);
}

const EMPTY = Object.freeze({ list: [], of: {} });
export function foldersOf(machine, all = shared(FOLDERS) ?? {}) {
  const d = all[keyOf(machine)];
  return d && Array.isArray(d.list) ? { list: d.list, of: d.of && typeof d.of === "object" ? d.of : {} } : EMPTY;
}

export function changeFolders(machine, fn) {
  const next = fn(foldersOf(machine));
  setShared(FOLDERS, { ...(shared(FOLDERS) ?? {}), [keyOf(machine)]: { list: next.list, of: next.of } });
}

export const newFolderId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Put a space in a folder ("" takes it out, rules included).
export const putInFolder = (machine, spaceId, folderId) =>
  changeFolders(machine, (d) => ({ ...d, of: { ...d.of, [spaceId]: folderId ?? "" } }));

// How deep a folder's rules reach into a path (0: not at all). Rules are comma-separated: a
// folder name ("my-project") matches anywhere in the path, a path ("~/code/client-*") from its
// start; * stands for any part of one folder name, ~ for a home folder on any machine.
const toSlash = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
export function ruleReach(rules, path) {
  const p = toSlash(path);
  if (!p) return 0;
  return Math.max(
    0,
    ...String(rules ?? "")
      .split(",")
      .map((raw) => {
        const r = toSlash(raw.trim());
        if (!r) return 0;
        const body = r
          .replace(/^~/, "\u0000")
          .split("*")
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]*")
          .replace("\u0000", "(?:/home/[^/]+|/Users/[^/]+|/root)");
        const m = new RegExp(`${/^[/~]/.test(r) ? "^" : "(?:^|/)"}${body}(?:/|$)`, "i").exec(p);
        return m ? 1 + m.index + m[0].replace(/\/$/, "").length : 0;
      }),
  );
}

// A space's folder id, or null: where it was put, else the folder whose rules reach deepest
// into where it works (the first on a tie).
export function folderFor(spaceId, place, data) {
  if (spaceId in data.of) {
    const id = data.of[spaceId];
    return data.list.some((f) => f.id === id) ? id : null;
  }
  let best = null;
  let most = 0;
  for (const f of data.list) {
    const n = ruleReach(f.rules, place);
    if (n > most) {
      best = f.id;
      most = n;
    }
  }
  return best;
}

// "~/x" with this computer's home, for space.new's folder.
export function expandHome(path, home) {
  return path?.startsWith("~") ? `${home}${path.slice(1)}` : path;
}
