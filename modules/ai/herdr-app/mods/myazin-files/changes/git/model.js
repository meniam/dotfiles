// Pure transformations: Git output → changed files → tree/diff display rows.
// No Herdr APIs or filesystem access belong here, so parsing stays testable.

// Scopes whose file comes from a commit, not from the status.
export const COMMIT_SCOPES = ["commit", "committed", "patch", "history", "review"];

/** Parse `git diff --numstat -z` without losing tabs inside filenames. */
function parseNumstat(text) {
  // Filenames such as "constructor" and "__proto__" must be ordinary keys.
  const stats = Object.create(null);
  for (const entry of text.split("\0")) {
    const [added, deleted, ...pathParts] = entry.split("\t");
    if (!pathParts.length) continue;

    // Git uses '-' instead of a line count for binary files.
    stats[pathParts.join("\t")] = {
      add: Number(added) || 0,
      del: Number(deleted) || 0,
      binary: added === "-",
    };
  }
  return stats;
}

// What each unmerged status means, in Git's X (yours) and Y (incoming) columns.
const CONFLICT_KINDS = {
  UU: "both edited",
  AA: "both added",
  DD: "both deleted",
  DU: "deleted by you",
  UD: "deleted incoming",
  AU: "added by you",
  UA: "added incoming",
};

/**
 * Combine porcelain-v1 status with [index, working-tree] numstat output.
 * Callers disable rename detection so each NUL-delimited entry has one path.
 * A partially staged file belongs to both groups, with separate statistics.
 */
export function changedFiles(status, numstats) {
  const statistics = numstats.map(parseNumstat);
  const emptyStats = { add: 0, del: 0 };

  return status
    .split("\0")
    .filter((entry) => entry && !entry.startsWith("!! "))
    .map((entry) => {
      // Porcelain's X column describes the index; Y describes the working tree.
      const xy = entry.slice(0, 2);
      const path = entry.slice(3);
      const fresh = xy === "??";
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const stagedStats = statistics[0]?.[path] ?? emptyStats;
      const unstagedStats = statistics[1]?.[path] ?? emptyStats;

      return {
        path,
        fresh,
        conflict,
        conflictKind: conflict ? CONFLICT_KINDS[xy] : null,
        // `unstaged` stays true for a conflict; the sidebar lists conflicts apart.
        staged: !fresh && !conflict && xy[0] !== " " && xy[0] !== "?",
        unstaged: fresh || conflict || xy[1] !== " ",
        status: conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M",
        stagedStatus: conflict ? "U" : xy[0],
        unstagedStatus: fresh ? "A" : conflict ? "U" : xy[1],
        stagedStats,
        unstagedStats,
        add: stagedStats.add + unstagedStats.add,
        del: stagedStats.del + unstagedStats.del,
        binary: Boolean(stagedStats.binary || unstagedStats.binary),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Build directory-first display rows, omitting descendants of closed folders. */
// `stats(file)` -> { add, del } gives each folder the sum of the files under it;
// `tint(file)` -> colour or null gives it the colour of the first file inside that has one.
export function fileTree(files, closed = new Set(), stats = () => null, tint = () => null) {
  const root = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    parts.pop(); // The final component is the filename, not a directory.
    let node = root;
    let path = "";
    const own = stats(file);
    const color = tint(file);

    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      if (!node.dirs.has(part)) {
        node.dirs.set(part, { path, dirs: new Map(), files: [], add: 0, del: 0, color: null });
      }
      node = node.dirs.get(part);
      node.add += own?.add || 0;
      node.del += own?.del || 0;
      node.color ??= color;
    }
    node.files.push(file);
  }

  const rows = [];
  function walk(node, depth) {
    const directories = [...node.dirs].sort(([a], [b]) => a.localeCompare(b));
    for (const [name, directory] of directories) {
      rows.push({ kind: "folder", name, path: directory.path, depth, add: directory.add, del: directory.del, color: directory.color });
      if (!closed.has(directory.path)) walk(directory, depth + 1);
    }
    for (const file of node.files) {
      rows.push({ kind: "file", file, depth });
    }
  }

  walk(root, 0);
  return rows;
}

// Text draws a tab as nothing. Expand it to the next four-column stop. A line without a tab
// comes back as is, and one with tabs is cut at them: QuickJS ran the old regex over a long
// tabless line in time growing with its square, and a diff of long lines froze the app.
export function expandTabs(text) {
  if (!text.includes("\t")) return text;
  const parts = text.split("\t");
  const out = [];
  let column = 0;
  for (let i = 0; i < parts.length; i++) {
    out.push(parts[i]);
    column += parts[i].length;
    if (i < parts.length - 1) {
      const spaces = 4 - (column % 4);
      out.push(" ".repeat(spaces));
      column += spaces;
    }
  }
  return out.join("");
}

/**
 * Attach old/new line numbers to unified diff lines. Hunk headers reset both
 * counters; metadata such as "No newline at end of file" consumes neither.
 */
export function diffRows(lines) {
  let oldLine = 0;
  let newLine = 0;
  return lines.map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      return { kind: "@", text };
    }

    const kind = text[0];
    if (kind === "-") return { kind, old: oldLine++, text: expandTabs(text.slice(1)) };
    if (kind === "+") return { kind, next: newLine++, text: expandTabs(text.slice(1)) };
    if (kind === " ") {
      return { kind, old: oldLine++, next: newLine++, text: expandTabs(text.slice(1)) };
    }
    return { kind: "", text };
  });
}

// Words of a line with where each starts: a run of letters and digits, a run of spaces, or
// one other character.
const WORDS = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const MARK_LINE = 300;
const MARK_WORDS = 120;
// A pair where more than this share of a line changed is a rewrite: marking all of it says
// nothing the row's colour doesn't.
const MARK_SHARE = 0.6;

function wordsOf(text) {
  return Array.from(text.matchAll(WORDS), (m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
}

// The character ranges of `a` and of `b` that the other lacks, by the longest common run of
// words (the middle only: the words the lines share at either end are skipped first).
function changedRanges(a, b) {
  let head = 0;
  while (head < a.length && head < b.length && a[head].text === b[head].text) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail).text === b.at(-1 - tail).text) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  if (x.length > MARK_WORDS || y.length > MARK_WORDS) return null;
  // lcs[i][j]: how many words x[i..] and y[j..] share in order.
  const lcs = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      lcs[i][j] = x[i].text === y[j].text ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const gone = [];
  const came = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i].text === y[j].text) { i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) gone.push(x[i++]);
    else came.push(y[j++]);
  }
  gone.push(...x.slice(i));
  came.push(...y.slice(j));
  const join = (words) => {
    const ranges = [];
    for (const w of words) {
      if (ranges.length && ranges.at(-1)[1] === w.start) ranges.at(-1)[1] = w.end;
      else ranges.push([w.start, w.end]);
    }
    return ranges;
  };
  return { gone: join(gone), came: join(came) };
}

const share = (ranges, text) => ranges.reduce((sum, [from, to]) => sum + to - from, 0) / Math.max(1, text.length);

/**
 * Mark the words a replacement changed: each "-" row of a block and the "+" row at the same
 * position (as splitDiffRows pairs them) get `marks`, the [from, to) ranges of their text
 * the other row lacks. A pair that is mostly different, or too long to compare, has none.
 */
export function markWords(rows) {
  for (let i = 0; i < rows.length; ) {
    if (rows[i].kind !== "-") { i++; continue; }
    let j = i;
    while (rows[j]?.kind === "-") j++;
    let k = j;
    while (rows[k]?.kind === "+") k++;
    for (let n = 0; n < Math.min(j - i, k - j); n++) {
      const old = rows[i + n];
      const next = rows[j + n];
      if (old.text.length > MARK_LINE || next.text.length > MARK_LINE) continue;
      const found = changedRanges(wordsOf(old.text), wordsOf(next.text));
      if (!found || (share(found.gone, old.text) > MARK_SHARE && share(found.came, next.text) > MARK_SHARE)) continue;
      if (found.gone.length) old.marks = found.gone;
      if (found.came.length) next.marks = found.came;
    }
    i = Math.max(j, k);
  }
  return rows;
}

/**
 * Align each replacement block by position, not textual similarity. Missing
 * counterparts become blank cells. Never pair across context or hunk boundaries.
 */
export function splitDiffRows(rows) {
  const paired = [];
  const removed = [];
  const added = [];

  function flushReplacement() {
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      paired.push({
        kind: "pair",
        left: removed[index] ?? null,
        right: added[index] ?? null,
      });
    }
    removed.length = 0;
    added.length = 0;
  }

  for (const row of rows) {
    if (row.kind === "-") removed.push(row);
    else if (row.kind === "+") added.push(row);
    else {
      flushReplacement();
      // Context appears on both sides; headers and metadata span both columns.
      paired.push(row.kind === " " ? { kind: "pair", left: row, right: row } : row);
    }
  }
  flushReplacement();
  return paired;
}

const CONTEXT_LINES = 3;

// Split a conflicted file into its plain lines and its marked blocks, each line
// keeping its number in the file. A marker with no end stays plain text.
function conflictParts(text) {
  // A CRLF file's lines lose their \r, or `=======\r` never closes a block.
  const lines = text
    .replace(/\r?\n$/, "")
    .split("\n")
    .map((text, index) => ({ text: text.endsWith("\r") ? text.slice(0, -1) : text, line: index + 1 }));
  const parts = [];
  let plain = [];
  // A block that runs to the end unclosed means no later one closes either: past its first
  // `=======` no `>>>>>>>` follows. Trying each later `<<<<<<<` again read to the end each
  // time, 2.8 s for 4000 stray markers.
  let unclosed = false;
  for (let i = 0; i < lines.length; i++) {
    const block = !unclosed && /^<{7}( |$)/.test(lines[i].text) ? readBlock(lines, i) : null;
    if (!block && /^<{7}( |$)/.test(lines[i].text)) unclosed = true;
    if (!block) {
      plain.push(lines[i]);
      continue;
    }
    parts.push({ plain }, { block });
    plain = [];
    i = block.end;
  }
  parts.push({ plain });
  return parts;
}

// One block from its `<<<<<<<`: yours, the optional `|||||||` base, and incoming.
function readBlock(lines, start) {
  const block = { open: lines[start], yours: [], base: [], incoming: [], end: start };
  let section = block.yours;
  for (let i = start + 1; i < lines.length; i++) {
    const { text } = lines[i];
    if (section === block.yours && /^\|{7}( |$)/.test(text)) {
      block.baseMarker = lines[i];
      section = block.base;
    } else if (section !== block.incoming && text === "=======") {
      block.divider = lines[i];
      section = block.incoming;
    } else if (section === block.incoming && /^>{7}( |$)/.test(text)) {
      block.close = lines[i];
      block.end = i;
      return block;
    } else {
      section.push(lines[i]);
    }
  }
  return null;
}

/**
 * Rows for showing a conflicted file with its traditional markers: only the
 * blocks, with a few lines around each. `inline` keeps the file as it is;
 * `split` puts yours on the left and incoming on the right. Null if no markers.
 */
export function conflictRows(text) {
  const parts = conflictParts(text);
  const count = parts.filter((part) => part.block).length;
  if (!count) return null;
  const inline = [];
  const split = [];
  const context = (entry) => ({ kind: " ", old: entry.line, next: entry.line, text: entry.text });
  const marker = (entry) => ({
    kind: "marker",
    old: entry.line,
    next: entry.line,
    text: entry.text,
  });
  // Two blocks close together share the lines between them, so show those once.
  let shownUpTo = 0;
  const addContext = (entries) => {
    for (const entry of entries) {
      if (entry.line <= shownUpTo) continue;
      shownUpTo = entry.line;
      inline.push(context(entry));
      split.push({ kind: "pair", left: context(entry), right: context(entry) });
    }
  };
  let number = 0;
  parts.forEach((part, index) => {
    if (!part.block) return;
    number++;
    const { open, yours, baseMarker, base, divider, incoming, close } = part.block;
    const before = parts[index - 1].plain;
    const after = parts[index + 1].plain;
    const heading = { kind: "@", text: `Conflict ${number} of ${count} · line ${open.line}` };
    inline.push(heading);
    split.push(heading);
    addContext(before.slice(-CONTEXT_LINES));

    inline.push(marker(open));
    for (const entry of yours)
      inline.push({ kind: "yours", next: entry.line, old: entry.line, text: entry.text });
    if (baseMarker) {
      inline.push(marker(baseMarker));
      for (const entry of base)
        inline.push({ kind: "base", next: entry.line, old: entry.line, text: entry.text });
    }
    inline.push(marker(divider));
    for (const entry of incoming)
      inline.push({ kind: "incoming", next: entry.line, old: entry.line, text: entry.text });
    inline.push(marker(close));

    split.push({ kind: "pair", left: marker(open), right: marker(close) });
    for (let i = 0; i < Math.max(yours.length, incoming.length); i++) {
      const left = yours[i] && { kind: "yours", old: yours[i].line, text: yours[i].text };
      const right = incoming[i] && {
        kind: "incoming",
        next: incoming[i].line,
        text: incoming[i].text,
      };
      split.push({ kind: "pair", left: left ?? null, right: right ?? null });
    }
    split.push({ kind: "pair", left: marker(divider), right: marker(divider) });

    shownUpTo = close.line;
    addContext(after.slice(0, CONTEXT_LINES));
  });
  return { inline, split, count };
}

// `git log` records separated by \x1e; fields by \0: hash, short hash, author,
// email, unix time, subject, body. Git adds a newline after each record.
export function parseLog(text) {
  return text
    .split("\x1e")
    .filter((record) => record.includes("\0"))
    .map((record) => {
      const [hash, short, author, email, at, parents = "", subject, body = ""] = record
        .replace(/^\n/, "")
        .split("\0");
      return {
        hash,
        short,
        author,
        email,
        at: Number(at),
        parents: parents.split(" ").filter(Boolean),
        subject,
        body: body.trim(),
      };
    });
}

// `git log --shortstat` records led by \x1e: the hash, then one line of totals. A commit
// that changes no files has no such line and counts zeros.
export function parseLogStats(text) {
  const stats = new Map();
  for (const record of text.split("\x1e")) {
    const hash = /^[0-9a-f]+/.exec(record)?.[0];
    if (!hash) continue;
    const count = (pattern) => Number(pattern.exec(record)?.[1] ?? 0);
    stats.set(hash, {
      files: count(/(\d+) files? changed/),
      add: count(/(\d+) insertions?\(\+\)/),
      del: count(/(\d+) deletions?\(-\)/),
    });
  }
  return stats;
}

// Combine `show --numstat -z` and `show --name-status -z` output for one commit.
// Binary files report "-" counts. Status falls back to M when a path is missing.
export function commitFiles(numstat, nameStatus) {
  const status = new Map();
  const fields = nameStatus.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) status.set(fields[i + 1], fields[i][0]);
  return numstat
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      // A path may hold a tab itself: everything after the second tab is the path.
      const [add, del, ...pathParts] = line.split("\t");
      const path = pathParts.join("\t");
      const binary = add === "-";
      return {
        path,
        add: binary ? 0 : Number(add),
        del: binary ? 0 : Number(del),
        binary,
        status: status.get(path) ?? "M",
      };
    });
}

// Date words per language. Herdr's JavaScript has no Intl, so they are written out;
// a language is added here and in the `dates.locale` enum of mod.schema.json.
const LOCALES = {
  en: {
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    monthsLong: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    daysLong: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    units: { y: "y", mo: "mo", w: "w", d: "d", h: "h", m: "m" },
    ago: (n, unit) => `${n}${unit} ago`,
    now: "just now",
  },
  ru: {
    months: ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"],
    monthsLong: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
    days: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
    daysLong: ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"],
    units: { y: "г.", mo: "мес.", w: "нед.", d: "дн.", h: "ч", m: "мин" },
    ago: (n, unit) => `${n} ${unit} назад`,
    now: "только что",
  },
};
const words = (locale) => LOCALES[locale] ?? LOCALES.en;

export function timeAgo(at, now = Date.now() / 1000, locale = "en") {
  const w = words(locale);
  const seconds = Math.max(0, now - at);
  for (const [unit, size] of [
    ["y", 31536000],
    ["mo", 2592000],
    ["w", 604800],
    ["d", 86400],
    ["h", 3600],
    ["m", 60],
  ])
    if (seconds >= size) return w.ago(Math.floor(seconds / size), w.units[unit]);
  return w.now;
}

// A commit body as paragraphs: git wraps lines at about 72 columns, which a wide panel
// would show as a narrow column. Lines of a paragraph are joined; blank lines, list items
// ("- ", "* ", "1. "), indented lines and trailers ("Key: value") keep their own line.
export function unwrapBody(body) {
  const keeps = (line) => /^\s/.test(line) || /^([-*+]|\d+[.)])\s/.test(line) || /^[\w-]+: \S/.test(line);
  const out = [];
  for (const line of body.split("\n")) {
    const last = out.length - 1;
    if (line.trim() && last >= 0 && out[last].trim() && !keeps(line) && !/^\s{4}/.test(out[last]))
      out[last] = `${out[last].trimEnd()} ${line.trim()}`;
    else out.push(line);
  }
  return out.join("\n");
}

const pad = (n) => String(n).padStart(2, "0");

// A date in one of the styles the `dates` settings offer (mod.schema.json), in the
// words of `locale`. Short styles leave out this year's year.
export function formatDate(at, style, locale = "en", now = new Date()) {
  const w = words(locale);
  const d = new Date(at * 1000);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const year = d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`;
  const short = `${d.getDate()} ${w.months[d.getMonth()]}${year}, ${time}`;
  const weekday = `${d.getDate()} ${w.months[d.getMonth()]}${year}, ${w.days[d.getDay()]} · ${time}`;
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
  const long = `${w.daysLong[d.getDay()]}, ${d.getDate()} ${w.monthsLong[d.getMonth()]} ${d.getFullYear()}, ${time}`;
  const ago = timeAgo(at, now.getTime() / 1000, locale);
  const styles = {
    relative: ago,
    short,
    "short-relative": `${short} · ${ago}`,
    weekday,
    "weekday-relative": `${weekday} · ${ago}`,
    iso,
    "iso-relative": `${iso} · ${ago}`,
    long,
  };
  return styles[style] ?? styles["short-relative"];
}

// "owner/repo" for a GitHub remote URL (https, git@, or ssh), else null.
export function githubRepo(remote) {
  const match =
    /^(?:(?:https?|git):\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/(?:git@)?github\.com(?::[0-9]+)?\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
      (remote ?? "").trim(),
    );
  return match && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(match[1]) ? match[1] : null;
}
