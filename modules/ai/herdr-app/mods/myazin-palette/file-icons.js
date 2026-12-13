// Picks a file's or folder's icon from Myazin Icons, the way VS Code's Material Icon Theme does.
// Shared between this repo's mods: each keeps an identical copy, because a mod can't import from
// another's folder. The icons themselves are read by path, so only Myazin Icons holds them.
import { appHome, readTextFile, watchFolder } from "herdr";

const PACK = "mods/myazin-icons";

// Read once per copy and shared by its views; reread only when Myazin Icons' folder changes.
let table = null;
let tableText;
let pending;
const iconCache = new WeakMap();
const MAX_CACHED_PATHS = 4096;
const MIN_WATCH_MS = 150;
const POLL_MS = 10000;
// The longest path rule in the table has this many parts; the tests check it.
const RULE_PARTS = 2;

// The table, or null when Myazin Icons isn't installed, so the caller keeps its own icons.
export async function loadFileIcons(reread = false) {
  if (!pending && (!table || reread))
    pending = readTable().finally(() => { pending = null; });
  await pending;
  return table;
}

// Keeps view.fileIcons current and redraws the view when it changes: now, whenever Myazin Icons'
// folder changes, as on an update, and every 10 seconds while there's no folder to watch, so
// installing it needs no restart.
export function followFileIcons(view, cx) {
  view.fileIcons ??= null;
  const show = async (cx, reread) => {
    const next = await loadFileIcons(reread);
    if (next === view.fileIcons) return;
    view.fileIcons = next;
    cx.notify();
  };
  cx.spawn(async (cx) => {
    await show(cx, false);
    const root = `${appHome()}/${PACK}`.replace(/\\/g, "/");
    const wait = (ms) => new Promise((done) => cx.timer.after(ms, done));
    for (;;) {
      try {
        // Arm the watch while the timer runs so fast batches can't spin the loop.
        const [paths] = await Promise.all([watchFolder(root), wait(MIN_WATCH_MS)]);
        if (!paths.some((path) => {
          const changed = path.replace(/\\/g, "/");
          return changed === root || changed === `${root}/icons.json`;
        })) continue;
      } catch {
        await wait(POLL_MS);
      }
      await show(cx, true);
    }
  });
}

async function readTable() {
  try {
    const text = await readTextFile(`${appHome()}/${PACK}/icons.json`);
    if (!text || text === tableText) return;
    const read = JSON.parse(text);
    if (typeof read?.file === "string" && typeof read.folder === "string" && read.fileNames && read.folderNames && read.fileExtensions) {
      table = read;
      tableText = text;
    }
  } catch {
    // Keep the last good table while a pack is being replaced.
  }
}

// Herdr's settings say nothing of light or dark, so a theme counts as light when its background is.
export function isLight(background) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(background ?? "")?.[1];
  if (!hex) return false;
  const [r, g, b] = hex.length === 3 ? [...hex].map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128;
}

function ownIcon(map, key) {
  return map && Object.hasOwn(map, key) && typeof map[key] === "string" ? map[key] : undefined;
}

// path: the full path, so a rule such as .github/workflows matches whichever folder is on show.
// A rule for a path beats a name, a name beats an extension, the longest extension wins, and
// the language VS Code would give the file comes last.
export function fileIcon(table, path, { dir = false, open = false, light = false } = {}) {
  if (!table) return null;
  let cache = iconCache.get(table);
  if (!cache) {
    cache = new Map();
    iconCache.set(table, cache);
  }
  const key = `${dir ? 1 : 0}${open ? 1 : 0}${light ? 1 : 0}${path}`;
  if (cache.has(key)) return cache.get(key);
  const parts = path.toLowerCase().split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  const find = (kind, key) => (light && ownIcon(table.light?.[kind], key)) || ownIcon(table[kind], key);
  const names = dir ? "folderNames" : "fileNames";
  let icon;
  for (let i = Math.max(0, parts.length - RULE_PARTS); i < parts.length - 1 && !icon; i++)
    icon = find(names, parts.slice(i).join("/"));
  icon ??= find(names, name);
  for (let dot = name.indexOf("."); !dir && !icon && dot !== -1; dot = name.indexOf(".", dot + 1))
    icon = find("fileExtensions", name.slice(dot + 1));
  // Then the icon of the file's language, as VS Code knows it by name or extension (build.py).
  if (!dir && !icon) icon = find("languageNames", name);
  for (let dot = name.indexOf("."); !dir && !icon && dot !== -1; dot = name.indexOf(".", dot + 1))
    icon = find("languageExtensions", name.slice(dot + 1));
  icon ??= dir ? table.folder : table.file;
  if (dir && open) icon = find("open", icon) ?? icon;
  const picture = `${PACK}/icons/${icon}.svg`;
  // Drop old paths in batches so scrolling through large trees keeps memory bounded.
  if (cache.size >= MAX_CACHED_PATHS) cache.clear();
  cache.set(key, picture);
  return picture;
}
