// Persist navigation only. Listings, Git status and file contents stay in memory.
const KEY = "myazin-files.tree.v1";
const valid = (path) => typeof path === "string" && path.length <= 4096 &&
  !path.includes("\0") && !path.includes("\\") && !path.includes(":") &&
  path.split("/").every((part) => part && part !== "." && part !== ".." && part !== ".git");

export function readTrees() {
  const saved = new Map();
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(data)) return saved;
    for (const item of data.slice(-8)) {
      if (typeof item?.key !== "string" || !Array.isArray(item.folders)) continue;
      const folders = new Set(item.folders.slice(0, 100).filter(valid));
      const pageSizes = new Map();
      for (const pair of Array.isArray(item.pages) ? item.pages.slice(0, 16) : []) {
        if (!Array.isArray(pair)) continue;
        const [path, size] = pair;
        if ((path === "" || folders.has(path)) && Number.isInteger(size) && size >= 500 && size <= 10000)
          pageSizes.set(path, size);
      }
      const row = Number.isInteger(item.row) && item.row >= 0 && item.row < 1000000 ? item.row : 0;
      saved.set(item.key, { folders, pageSizes, row, rootClosed: item.rootClosed === true });
    }
  } catch { /* Storage is optional. */ }
  return saved;
}

export function storeTrees(saved, current) {
  try {
    const items = [...saved, [current.key, current]].slice(-8).map(([key, tree]) => ({
      key, folders: [...tree.folders].slice(0, 100), rootClosed: tree.rootClosed,
      row: tree.treeRow ?? tree.row ?? 0, pages: [...tree.pageSizes].slice(0, 16),
    }));
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch { /* A full or disabled store must not interrupt navigation. */ }
}
