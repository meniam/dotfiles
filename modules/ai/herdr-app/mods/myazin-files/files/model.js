// What the folder, Git and editors say, as plain data. No drawing and no side effects.
export const PER_FOLDER = 500;
// Bound cached listings and Git marks independently of the visible tree.
export const TOTAL_ROWS = 5000;
export const MAX_CHARS = 400000;
export const LIVE_MAX_CHARS = 600000;

// Editors found by app ID: a Nix or per-user install isn't in /Applications.
// More can be added under `settings.editors` in mod.json.
// bins: the editor's commands on Linux, first found wins; Code - OSS builds name theirs
// `code-oss`. Winc goes first, then VS Code; Zed and Cursor are left out on purpose.
export const EDITORS = [
  // No known Windows or Linux command, so macOS only here
  { name: "Winc", bundle: "com.deeix.winc" },
  { name: "VS Code", bundle: "com.microsoft.VSCode", exe: "Code.exe", bins: ["code", "code-oss"] },
  { name: "Windsurf", bundle: "com.exafunction.windsurf", exe: "Windsurf.exe", bins: ["windsurf"] },
  { name: "Sublime Text", bundle: "com.sublimetext.4", exe: "sublime_text.exe", bins: ["subl"] },
  // Nova is macOS-only, no Windows or Linux executable
  { name: "Nova", bundle: "com.panic.Nova" },
  // Typora reads only markdown: offered for markdown files.
  { name: "Typora", bundle: "abnerworks.Typora", exe: "Typora.exe", bins: ["typora"], markdown: true },
];

const LANGUAGES = {
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  toml: "yaml",
  jsonc: "json",
  svelte: "html",
  vue: "html",
};

export const baseName = (path) => path.split("/").pop();
export const parentOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";

const extOf = (path) => {
  const name = baseName(path);
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
};
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
export const isImage = (path) => IMAGES.has(extOf(path));
export const isMarkdown = (path) => ["md", "markdown"].includes(extOf(path));

// A link or image source in a Markdown file as an absolute path, from the file's folder.
// Web addresses and other schemes aren't paths, so they come back null.
export function resolvePath(folder, link) {
  let rel = String(link ?? "").replace(/^file:\/\//, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(rel)) return null;
  rel = rel.replace(/[?#].*$/, "");
  try {
    rel = decodeURIComponent(rel);
  } catch {}
  if (!rel) return null;
  const parts = rel.startsWith("/") ? [""] : folder.split("/");
  for (const part of rel.split("/")) {
    if (part === "..") parts.length > 1 && parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/") || "/";
}

// A code fence, at any indent (one in a list item is indented): its indent, its run of
// backticks or tildes, and what follows, the language.
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
// `[label]: url "title"`, which reference links and images are resolved against.
// Front matter: `---` on a file's first line (a byte-order mark allowed) up to the next
// `---` or `...`. Only when empty or opening with a `key:` or a `#` comment, so a file that
// merely starts with a rule and some prose is left as it is.
const FRONT_OPEN = /^\uFEFF?---\s*$/;
const FRONT_CLOSE = /^(---|\.\.\.)\s*$/;
const FRONT_FIRST = /^\s*(#|["']?[\w.-]+["']?\s*:(\s|$))/;
export function frontMatter(source) {
  if (!FRONT_OPEN.test(source[0]?.replace(/\r$/, "") ?? "")) return null;
  const lines = [];
  for (let i = 1; i < source.length; i++) {
    const line = source[i].replace(/\r$/, "");
    if (FRONT_CLOSE.test(line)) {
      const first = lines.find((l) => l.trim());
      return first === undefined || FRONT_FIRST.test(first) ? { end: i, text: lines.join("\n") } : null;
    }
    lines.push(line);
  }
  return null;
}

export const REFERENCE = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^([*+-]|\d{1,9}[.)])\s+/;

// The line (from 1) of the heading `title` names in markdown `text`, as Obsidian's
// `[[Note#Heading]]` does: by its text, in any case; 0 when there's none.
export function headingLine(text, title) {
  const want = headingAnchor(title);
  const lines = String(text).split("\n");
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(```|~~~)/.exec(lines[i]);
    if (open) fence = fence === null ? open[1] : fence === open[1] ? null : fence;
    if (fence !== null) continue;
    const heading = HEADING.exec(lines[i]);
    if (heading && headingAnchor(heading[2]) === want) return i + 1;
  }
  return 0;
}

// The `#anchor` GitHub gives a heading: lower case, punctuation dropped, spaces as dashes.
// An underscore inside a word stays (`snake_case`); one marking emphasis (`_word_`) goes.
export function headingAnchor(title) {
  return String(title)
    .replace(/<[^>]*>/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]/g, "")
    .replace(/(^|[^\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const attribute = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v != null);
const pixels = (value) => (/^\d+$/.test(value ?? "") ? Number(value) : undefined);

// A line made only of pictures, as `{ items }`, or null when anything else is on it:
// `![alt](src)` and `![alt][ref]`, each maybe in a link (`[![alt](src)](href)`), and HTML
// `<img>`, maybe in `<a href>` or a wrapper such as `<p>`. Markdown images must start the
// line (or follow a list marker, kept as `bullet`); an indented one is code or belongs to the
// item above. HTML may be indented, as it is inside a `<div>`.
export function imageLine(line, refs, folder) {
  let rest = line.replace(/\r$/, "");
  const html = /^\s*</.test(rest);
  let bullet = false;
  const marker = LIST_ITEM.exec(rest);
  if (marker) {
    bullet = true;
    rest = rest.slice(marker[0].length);
  } else if (!html && /^\s/.test(rest)) return null;
  const items = [];
  let href = null;
  const source = (src) => {
    const link = String(src ?? "").trim();
    if (/^https?:\/\//i.test(link)) return { url: link };
    const path = resolvePath(folder, link);
    return path && isImage(path) ? { path } : null;
  };
  const MD = /!\[([^\]]*)\](?:\(\s*(?:<([^>]*)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)|\[([^\]]*)\])/y;
  const LINK_END = /\](?:\(\s*(?:<([^>]*)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)|\[([^\]]*)\])/y;
  let at = 0;
  const sticky = (pattern) => {
    pattern.lastIndex = at;
    const match = pattern.exec(rest);
    if (match) at = pattern.lastIndex;
    return match;
  };
  const markdownImage = () => {
    const m = sticky(MD);
    if (!m) return null;
    const src = m[4] != null ? refs.get((m[4] || m[1]).toLowerCase()) : (m[2] ?? m[3]);
    return { alt: m[1], ...source(src) };
  };
  while (at < rest.length) {
    if (sticky(/\s+/y)) continue;
    if (rest[at] === "[" && rest[at + 1] === "!") {
      at++;
      const item = markdownImage();
      const end = item && sticky(LINK_END);
      if (!end) return null;
      items.push({ ...item, href: end[3] != null ? refs.get(end[3].toLowerCase()) ?? null : (end[1] ?? end[2]) });
      continue;
    }
    // Obsidian's embed, `![[cat.png]]` or `![[cat.png|300]]`, beside the note.
    if (rest.startsWith("![[", at)) {
      const m = sticky(/!\[\[([^\]|#]+)(?:\|(\d+)(?:x(\d+))?)?\]\]/y);
      const src = m && source(m[1]);
      if (!src) return null;
      items.push({ alt: "", ...src, href, width: m[2] ? Number(m[2]) : undefined, height: m[3] ? Number(m[3]) : undefined });
      continue;
    }
    if (rest[at] === "!") {
      const item = markdownImage();
      if (!item) return null;
      items.push({ ...item, href });
      continue;
    }
    if (!html && !bullet && rest[at] === "<") return null;
    const tag = sticky(/<[^>]*>/y);
    if (!tag) return null;
    const name = /^<\/?([a-z]+)/i.exec(tag[0])?.[1]?.toLowerCase();
    if (name === "img") {
      const src = source(attribute(tag[0], "src"));
      items.push({ alt: attribute(tag[0], "alt") ?? "", ...src, href, width: pixels(attribute(tag[0], "width")), height: pixels(attribute(tag[0], "height")) });
    } else if (name === "a") href = tag[0].startsWith("</") ? null : (attribute(tag[0], "href") ?? null);
    else if (!["p", "div", "span", "center", "picture", "source", "br"].includes(name)) return null;
  }
  // One that can't be drawn (a PDF, a missing reference, a `data:` source) leaves the whole
  // line to TextView, so nothing on it is lost.
  if (!items.length || items.some((item) => !item.path && !item.url)) return null;
  return { bullet, items };
}

// Markdown as blocks for the preview. Herdr's TextView draws the text, split at each heading so
// an `#anchor` link can reach it (`anchor`), with the file's reference definitions added to
// every piece so its reference links still resolve. Code fences become code blocks the viewer
// draws itself. A line of pictures becomes an image block: one plain image as `image`, else
// `images`, consecutive lines in one block, a row each. Pictures inside a paragraph, a quote
// or under a list item are left to TextView. Front matter comes first as a `yaml` code block,
// as GitHub shows it apart from the text: TextView would draw its `---` as a rule and the
// YAML as one long heading.
// A link label as CommonMark matches it: case and runs of white space don't count.
const label = (text) => text.trim().replace(/\s+/g, " ").toLowerCase();

export function markdownBlocks(text, folder) {
  const all = String(text ?? "").split("\n");
  const front = frontMatter(all);
  const source = front ? all.slice(front.end + 1) : all;
  const refs = new Map();
  // Each definition's line, by its label.
  const definitions = new Map();
  let fence = null;
  for (const line of source) {
    const opens = FENCE.exec(line);
    if (fence) {
      if (opens && opens[2][0] === fence[0] && opens[2].length >= fence.length && !opens[3].trim()) fence = null;
      continue;
    }
    if (opens) {
      fence = opens[2];
      continue;
    }
    const ref = REFERENCE.exec(line);
    if (ref) {
      refs.set(ref[1].toLowerCase(), ref[2]);
      if (!definitions.has(label(ref[1]))) definitions.set(label(ref[1]), line);
    }
  }
  // The definitions a piece names in brackets go under it: all of them under every piece
  // made 600 sections of 600 definitions, 9 million characters drawn each frame.
  const appendixFor = (text) => {
    if (!definitions.size) return "";
    const used = new Set();
    for (let at = text.indexOf("["); at >= 0; at = text.indexOf("[", at + 1)) {
      const close = text.indexOf("]", at + 1);
      if (close < 0) break;
      const name = label(text.slice(at + 1, close));
      if (definitions.has(name)) used.add(definitions.get(name));
    }
    return used.size ? `\n\n${[...used].join("\n")}` : "";
  };
  const seen = new Map();
  const blocks = front ? [{ type: "code", lang: "yaml", text: front.text }] : [];
  let lines = [];
  let anchor = null;
  const flush = () => {
    if (lines.some((line) => line.trim() && !REFERENCE.test(line))) {
      const text = lines.join("\n");
      const block = { type: "text", text: text + appendixFor(text) };
      if (anchor) block.anchor = anchor;
      blocks.push(block);
    }
    lines = [];
    anchor = null;
  };
  let code = null;
  for (const line of source) {
    if (code) {
      const closes = FENCE.exec(line);
      if (closes && closes[2][0] === code.fence[0] && closes[2].length >= code.fence.length && !closes[3].trim()) {
        blocks.push({ type: "code", lang: code.lang, text: code.lines.join("\n") });
        code = null;
      } else code.lines.push(line.replace(/\r$/, "").replace(new RegExp(`^ {0,${code.indent}}`), ""));
      continue;
    }
    const opens = FENCE.exec(line);
    if (opens && !(opens[2][0] === "`" && opens[3].includes("`"))) {
      flush();
      code = { fence: opens[2], indent: opens[1].length, lang: opens[3].trim().split(/[\s{,]/)[0], lines: [] };
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const base = headingAnchor(heading[2]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      anchor = n ? `${base}-${n}` : base;
    }
    const row = !heading && imageLine(line, refs, folder);
    if (row) {
      flush();
      const last = blocks.at(-1);
      if (last?.type === "images") last.rows.push(row);
      else blocks.push({ type: "images", rows: [row] });
      continue;
    }
    lines.push(line);
  }
  if (code) blocks.push({ type: "code", lang: code.lang, text: code.lines.join("\n") });
  flush();
  // One plain picture on its own stays the simple shape the viewer has always drawn.
  return blocks.map((block) => {
    const only = block.type === "images" && block.rows.length === 1 && block.rows[0].items.length === 1 && !block.rows[0].bullet ? block.rows[0].items[0] : null;
    return only && !only.href && !only.width && !only.height ? { type: "image", alt: only.alt, ...(only.path ? { path: only.path } : { url: only.url }) } : block;
  });
}

// Every picture the live preview can show, from one pass over the lines: the pictures of
// markdownBlocks without building its blocks (40 to 110 ms on a big file, after each save).
export function markdownImages(text, folder) {
  // The same passes as markdownBlocks: definitions outside fences and front matter, then
  // pictures outside code, with the same rule for what opens and closes a fence.
  const all = String(text ?? "").split("\n");
  const front = frontMatter(all);
  const source = front ? all.slice(front.end + 1) : all;
  const refs = new Map();
  let fence = null;
  for (const line of source) {
    const opens = FENCE.exec(line);
    if (fence) {
      if (opens && opens[2][0] === fence[0] && opens[2].length >= fence.length && !opens[3].trim()) fence = null;
      continue;
    }
    if (opens) {
      fence = opens[2];
      continue;
    }
    const c = line.charCodeAt(0);
    if (c !== 91 && c !== 32) continue;
    const ref = REFERENCE.exec(line);
    if (ref) refs.set(ref[1].toLowerCase(), ref[2]);
  }
  const out = [];
  let code = null;
  for (const line of source) {
    if (code) {
      const closes = FENCE.exec(line);
      if (closes && closes[2][0] === code[0] && closes[2].length >= code.length && !closes[3].trim()) code = null;
      continue;
    }
    const opens = FENCE.exec(line);
    if (opens && !(opens[2][0] === "`" && opens[3].includes("`"))) {
      code = opens[2];
      continue;
    }
    if (!/[!<]/.test(line) || HEADING.test(line)) continue;
    const row = imageLine(line, refs, folder);
    if (row) for (const item of row.items) out.push(item);
  }
  return out;
}

export function languageOf(path) {
  const name = baseName(path);
  const ext = name.includes(".") ? name.split(".").pop() : "txt";
  return LANGUAGES[ext] ?? ext;
}

// Directories first, each kind by name regardless of case, as VS Code's explorer reads.
// Herdr has no Intl, so localeCompare would put every capital before "a".
const byName = (a, b) => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

export function sortEntries(entries) {
  return [...entries].sort((a, b) => Number(b.dir) - Number(a.dir) || byName(a, b));
}

// `git status --porcelain=v1 -z`, keyed by absolute path. `staged` is true when the only
// change is in the index, which is where a diff of it has to look.
// How a path is compared: Git writes forward slashes and its own drive-letter case even on
// Windows, while the tree keeps the folder's own spelling, so marks are stored and looked up
// by this key. A POSIX path comes out unchanged unless its names hold a backslash.
export const markKey = (path) => path.replace(/\\/g, "/").replace(/^[A-Z]:/, (d) => d.toLowerCase());

// Statuses the way VS Code's Git extension reads them: the index's status first, then the
// work tree's over it, a conflict over both. `kind` picks the colour, `mark` is the letter.
// A deleted file doesn't colour its folders, and neither does an ignored one.
const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const INDEX_KINDS = {
  M: ["stageModified", "M"],
  A: ["added", "A"],
  D: ["stageDeleted", "D"],
  R: ["renamed", "R"],
  C: ["renamed", "C"],
};
const TREE_KINDS = {
  M: ["modified", "M"],
  D: ["deleted", "D"],
  A: ["added", "A"],
  R: ["renamed", "R"],
  T: ["modified", "T"],
};
const QUIET = new Set(["deleted", "stageDeleted", "ignored", "submodule"]);

export function statusOf(xy) {
  if (xy === "??") return { kind: "untracked", mark: "U" };
  if (xy === "!!") return { kind: "ignored", mark: null };
  if (CONFLICTS.has(xy)) return { kind: "conflicting", mark: "!" };
  const [kind, mark] = TREE_KINDS[xy[1]] ?? INDEX_KINDS[xy[0]] ?? ["modified", "M"];
  return { kind, mark };
}

// Sort by path components without splitting both paths on every comparison.
// NUL sorts before every filename character and cannot occur in a Git path.
const byPath = (a, b) => a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;

// `--ignored=matching` gives an ignored folder as one entry with a trailing slash, and
// renames come as two entries, the new path and then the old one.
export function parseStatus(stdout, top, submodules = []) {
  const found = [];
  // At most two names per result, including the old name of a rename.
  const entries = stdout.split("\0", TOTAL_ROWS * 2);
  for (let i = 0; i < entries.length && found.length < TOTAL_ROWS; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") i++;
    const status = statusOf(xy);
    found.push([
      markKey(`${top}/${entry.slice(3).replace(/\/$/, "")}`),
      { ...status, staged: status.kind !== "untracked" && status.kind !== "ignored" && xy[0] !== " " && xy[1] === " " },
    ]);
  }
  // VS Code marks every submodule, changed or not, and that mark wins.
  for (const path of submodules) found.push([markKey(`${top}/${path}`), { kind: "submodule", mark: "S", staged: false }]);
  for (const pair of found) pair.push(pair[0].replace(/\//g, "\0"));
  return Object.fromEntries(found.sort(byPath));
}

// `git diff -U0` as changes, by 0-based line in the file as it is now, each with the old
// lines it replaced. A hunk with new lines and none removed is added; with both, changed;
// with only removed lines, there's no line to colour, so it marks the place they were.
export function parseHunks(diff) {
  const hunks = [];
  let current = null;
  for (const text of diff.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (header) {
      const [, oldStart, removed, start, added] = header;
      const gone = removed === undefined ? 1 : Number(removed);
      const fresh = added === undefined ? 1 : Number(added);
      current = {
        line: fresh ? Number(start) - 1 : Number(start),
        count: fresh,
        kind: !fresh ? "removed" : gone ? "changed" : "added",
        oldStart: Number(oldStart),
        old: [],
      };
      hunks.push(current);
    } else if (current && text.startsWith("-")) current.old.push(text.slice(1));
  }
  return hunks;
}

// Tabs as spaces to the next multiple of 4. Whole pieces between tabs, never a character at
// a time: QuickJS copies the string on every `+=`, and a long line took seconds.
export function expandTabs(line) {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!text.includes("\t")) return text;
  const parts = text.split("\t");
  let column = 0;
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    // Columns count UTF-16 units of the piece, as `for...of` counted code points: the same for
    // all but astral characters, which are rare in code.
    out.push(parts[i]);
    column += [...parts[i]].length;
    if (i < parts.length - 1) {
      const spaces = 4 - (column % 4);
      out.push(" ".repeat(spaces));
      column += spaces;
    }
  }
  return out.join("");
}
const cleanLine = expandTabs;
export const fileLinesOf = (text) => text.split("\n").map(cleanLine);

// What to draw, top to bottom: the file's lines, and where a change is open, the lines it
// replaced. A closed removal is a thin row of its own, so it can be clicked without a line.
export function buildRows(lines, hunks, open) {
  const covering = new Map();
  const startingAt = new Map();
  const removedAt = new Map();
  for (const hunk of hunks) {
    if (hunk.kind === "removed") removedAt.set(Math.min(hunk.line, lines.length), hunk);
    else {
      startingAt.set(hunk.line, hunk);
      for (let i = hunk.line; i < Math.min(hunk.line + (hunk.count ?? lines.length), lines.length); i++)
        covering.set(i, hunk);
    }
  }
  const rows = [];
  const oldRows = (hunk) =>
    hunk.old.forEach((text, n) =>
      rows.push({
        key: `old-${hunk.oldStart + n}`,
        type: "old",
        number: hunk.oldStart + n,
        text: cleanLine(text),
        hunk,
      }),
    );
  for (let i = 0; i <= lines.length; i++) {
    const removal = removedAt.get(i);
    if (removal) {
      if (open.has(hunkKey(removal))) oldRows(removal);
      else rows.push({ key: `removed-${i}`, type: "removed", hunk: removal });
    }
    const starting = startingAt.get(i);
    if (starting && open.has(hunkKey(starting))) oldRows(starting);
    if (i < lines.length)
      rows.push({ key: `line-${i}`, type: "line", number: i + 1, text: lines[i], hunk: covering.get(i) });
  }
  return rows;
}

export const hunkKey = (hunk) => `${hunk.kind}-${hunk.oldStart}`;

// A path's own mark, or "ignored" when a folder above it is ignored: Git names only that folder.
export const changeOf = (marks, path) => {
  const key = markKey(path);
  if (marks[key]) return marks[key];
  for (let at = key.lastIndexOf("/"); at > 0; at = key.lastIndexOf("/", at - 1))
    if (marks[key.slice(0, at)]?.kind === "ignored") return marks[key.slice(0, at)];
  return null;
};

// The change a folder takes its colour from, as in VS Code: the first one inside it, in path
// order, that isn't deleted, ignored or a submodule.
// Worked out once per set of marks for every folder, by walking each change's path up: the
// tree asks for each folder on every frame, and scanning all changes for each of them took
// most of a second in a repository with thousands of changes. Marks are replaced, never
// changed in place, so the object itself is the key.
const FOLDER_CHANGES = new WeakMap();
export const holdsChange = (marks, folder) => {
  let folders = FOLDER_CHANGES.get(marks);
  if (!folders) {
    folders = new Map();
    for (const [path, change] of Object.entries(marks)) {
      if (QUIET.has(change.kind)) continue;
      for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
        const dir = path.slice(0, at);
        // Its folders above were set by the same earlier change.
        if (folders.has(dir)) break;
        folders.set(dir, change);
      }
    }
    FOLDER_CHANGES.set(marks, folders);
  }
  return folders.get(markKey(folder).replace(/\/+$/, "")) ?? null;
};

// Read-only view text: what can't be shown says why.
export function viewable(text) {
  if (text === null) return { problem: "This file is no longer available." };
  if (text.includes("\0")) return { problem: "This is a binary file, so there's no text to show." };
  return text.length > MAX_CHARS
    ? { text: `${text.slice(0, MAX_CHARS)}\n… (file truncated)` }
    : { text };
}
