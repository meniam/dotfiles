// display.js: which screen row shows which part of which line, once folds hide lines and soft
// wrap splits long ones. Code mode draws rows from this (views/editor.js); without wrap and
// folds a row is a line and none of it runs. Nothing here knows Herdr.
//
// Wrapped rows are counted per block of the document (editor/doc.js): an edit replaces only
// the blocks it touches, so the counts of the rest are kept by the block they belong to.
import { visualCol } from "./doc.js";

const counted = new WeakMap();
const SCAN = 100;

// Where a line breaks to fit `cols` screen columns: the start column of each row, and the
// indent (screen columns) rows after the first hang by: the line's own indent, at most half
// the width. A row breaks after a blank when one is in it, else at the width; a surrogate
// pair stays whole.
export function wrapLine(text, cols, tabSize) {
  const tabs = text.includes("\t");
  if (!cols || (tabs ? text.length * tabSize : text.length) <= cols) return { starts: [0], hang: 0 };
  let indentLen = 0;
  while (indentLen < text.length && (text[indentLen] === " " || text[indentLen] === "\t")) indentLen++;
  let hang = tabs ? visualCol(text, indentLen, tabSize) : indentLen;
  if (indentLen === text.length || hang > Math.floor(cols / 2)) hang = 0;
  const starts = [0];
  let v = 0;
  let rowV = 0;
  let room = cols;
  let lastBreak = -1;
  let breakV = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const w = c === 9 ? tabSize - (v % tabSize) : 1;
    // A break at an earlier blank can still leave this character past the edge (a wide
    // tab): then the row breaks again, before it.
    while (v + w - rowV > room && i > starts[starts.length - 1]) {
      let at = lastBreak > starts[starts.length - 1] ? lastBreak : i;
      let atV = at === lastBreak ? breakV : v;
      // Never between the halves of a surrogate pair: back before it, or past it when it
      // opens the row.
      if (at === i && (c & 0xfc00) === 0xdc00) {
        if (at - 1 > starts[starts.length - 1]) {
          at--;
          atV--;
        } else {
          at++;
          atV++;
        }
      }
      if (at >= text.length) break;
      starts.push(at);
      rowV = atV;
      room = cols - hang;
      lastBreak = -1;
    }
    v += w;
    if ((c === 32 || c === 9) && i >= indentLen) {
      lastBreak = i + 1;
      breakV = v;
    }
  }
  return { starts, hang };
}

// Rows each line of a block takes, summed: prefix[k] is the rows of its first k lines.
function blockRows(part, cols, tabSize) {
  const key = `${cols}:${tabSize}`;
  const known = counted.get(part);
  if (known?.key === key) return known.prefix;
  const n = part.lines.length;
  const prefix = new Int32Array(n + 1);
  for (let k = 0; k < n; k++) {
    const text = part.lines[k];
    const rows = (text.includes("\t") ? text.length * tabSize : text.length) <= cols ? 1 : wrapLine(text, cols, tabSize).starts.length;
    prefix[k + 1] = prefix[k] + rows;
  }
  counted.set(part, { key, prefix });
  return prefix;
}

// Merged runs of hidden lines [first, last] from folds { from, to } (core.js).
export function hiddenRuns(doc, folds) {
  const runs = folds
    .map((f) => [doc.lineAt(f.from) + 1, doc.lineAt(f.to)])
    .filter(([a, b]) => b >= a)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

export class LineMap {
  // cols: screen columns a row holds, 0 for no wrap. hidden: hiddenRuns().
  constructor(doc, { cols = 0, tabSize = 4, hidden = [] } = {}) {
    this.doc = doc;
    this.cols = cols;
    this.tabSize = tabSize;
    this.segs = new Map();
    if (cols) {
      this.parts = doc.blocks;
      this.blockStart = new Float64Array(this.parts.length + 1);
      for (let b = 0; b < this.parts.length; b++) this.blockStart[b + 1] = this.blockStart[b] + blockRows(this.parts[b], cols, tabSize)[this.parts[b].lines.length];
    }
    // Each hidden run: where its rows start, unhidden, and how many rows it hides.
    this.hidden = hidden.map(([a, b]) => {
      const start = this.absRow(a);
      return { a, b, start, count: this.absRow(b + 1) - start };
    });
    const hiddenRows = this.hidden.reduce((n, h) => n + h.count, 0);
    this.total = Math.max(1, this.absRow(doc.lineCount) - hiddenRows);
  }

  get identity() {
    return !this.cols && !this.hidden.length;
  }

  // Rows before `line` as if nothing were hidden.
  absRow(line) {
    if (!this.cols) return line;
    if (line >= this.doc.lineCount) return this.blockStart[this.parts.length];
    const part = this.doc.atLine(line);
    const b = this.parts.indexOf(part) >= 0 ? this.blockIndex(line) : this.blockIndex(line);
    return this.blockStart[b] + blockRows(this.parts[b], this.cols, this.tabSize)[line - this.parts[b].first];
  }

  blockIndex(line) {
    let lo = 0;
    let hi = this.parts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.parts[mid].first <= line) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // The line a row holds as if nothing were hidden, and which of its rows.
  lineOfAbs(abs) {
    if (!this.cols) {
      const line = Math.max(0, Math.min(this.doc.lineCount - 1, abs));
      return { line, sub: 0 };
    }
    let lo = 0;
    let hi = this.parts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.blockStart[mid] <= abs) lo = mid;
      else hi = mid - 1;
    }
    const part = this.parts[lo];
    const prefix = blockRows(part, this.cols, this.tabSize);
    const local = abs - this.blockStart[lo];
    let a = 0;
    let z = part.lines.length - 1;
    while (a < z) {
      const mid = (a + z + 1) >> 1;
      if (prefix[mid] <= local) a = mid;
      else z = mid - 1;
    }
    const line = part.first + a;
    return { line, sub: Math.max(0, Math.min(this.rowsOf(line) - 1, local - prefix[a])) };
  }

  isHidden(line) {
    for (const h of this.hidden) {
      if (line < h.a) return false;
      if (line <= h.b) return true;
    }
    return false;
  }

  // The first screen row of `line`; a hidden line answers its fold's header row.
  rowOf(line) {
    let hiddenBefore = 0;
    for (const h of this.hidden) {
      if (line < h.a) break;
      if (line <= h.b) return this.rowOf(h.a - 1);
      hiddenBefore += h.count;
    }
    return this.absRow(line) - hiddenBefore;
  }

  // The line and row within it that screen row `row` shows.
  lineAt(row) {
    row = Math.max(0, Math.min(this.total - 1, row));
    let abs = row;
    for (const h of this.hidden) {
      if (abs >= h.start) abs += h.count;
      else break;
    }
    return this.lineOfAbs(abs);
  }

  rowsOf(line) {
    return this.segments(line).starts.length;
  }

  // A line's rows: { starts, hang }, kept for the lines last asked for, with the line's
  // screen column table once a tabbed line needs one (screenOf).
  segments(line) {
    const text = this.doc.line(line);
    let known = this.segs.get(line);
    if (known?.text !== text) {
      if (this.segs.size > 2000) this.segs.clear();
      known = { text, table: null, ...(this.cols ? wrapLine(text, this.cols, this.tabSize) : { starts: [0], hang: 0 }) };
      this.segs.set(line, known);
    }
    return known;
  }

  // The screen column of column `col` of a line. A tabbed line walks once and keeps the
  // table: rows at the end of a long line asked it twice a row from the line's start.
  screenOf(line, col) {
    const known = this.segments(line);
    const { text } = known;
    if (!text.includes("\t")) return col;
    if (!known.table) {
      const table = new Int32Array(text.length + 1);
      let v = 0;
      for (let i = 0; i < text.length; i++) {
        table[i] = v;
        v = text.charCodeAt(i) === 9 ? v + this.tabSize - (v % this.tabSize) : v + 1;
      }
      table[text.length] = v;
      known.table = table;
    }
    return col <= text.length ? known.table[Math.max(0, col)] : known.table[text.length] + col - text.length;
  }

  // Which of a line's rows column `col` is on: the last one starting at or before it.
  subOf(line, col) {
    const { starts } = this.segments(line);
    let sub = 0;
    while (sub + 1 < starts.length && starts[sub + 1] <= col) sub++;
    return sub;
  }

  // One row of a line: its columns [from, to), screen columns [vFrom, vTo), and where its
  // text starts on screen (`x`, in columns: the hanging indent).
  row(line, sub) {
    const text = this.doc.line(line);
    const { starts, hang } = this.segments(line);
    const from = starts[sub] ?? 0;
    const to = sub + 1 < starts.length ? starts[sub + 1] : text.length;
    const vFrom = this.screenOf(line, from);
    const vTo = this.screenOf(line, to);
    return { from, to, vFrom, vTo, x: sub > 0 ? hang : 0, last: sub + 1 >= starts.length };
  }

  // The screen column (from the row's left) of column `col` of a line.
  xOf(line, col) {
    const sub = this.subOf(line, col);
    const r = this.row(line, sub);
    return { sub, x: this.screenOf(line, col) - r.vFrom + r.x };
  }

  // The column of a line's row nearest screen column `x` from the row's left. Past a row
  // that wraps on, the column stays on the row: before its last character.
  colAt(line, sub, x) {
    const text = this.doc.line(line);
    const r = this.row(line, sub);
    // Walks the row only, from its own start: colAtVisual from the line's start, as a
    // click near the end of a long line would, walked all of it.
    let col = colInRow(text, r.from, r.to, r.vFrom, x - r.x + r.vFrom, this.tabSize);
    col = Math.max(r.from, Math.min(col, r.last ? r.to : Math.max(r.from, r.to - 1)));
    const code = text.charCodeAt(col);
    if (col > r.from && code >= 0xdc00 && code <= 0xdfff) col--;
    return col;
  }

  // Up and Down by screen rows: `goal` is the screen column kept across short rows.
  vertical(pos, step, goal) {
    const { doc } = this;
    const { line, col } = doc.lineCol(pos);
    const here = this.xOf(line, col);
    if (goal === null || goal === undefined) goal = here.x;
    const row = this.rowOf(line) + here.sub + step;
    if (row < 0) return { pos: 0, goal };
    if (row >= this.total) return { pos: doc.length, goal };
    const at = this.lineAt(row);
    return { pos: doc.lineStart(at.line) + this.colAt(at.line, at.sub, goal), goal };
  }

  // The screen row a position shows on.
  rowOfPos(pos) {
    const { line, col } = this.doc.lineCol(pos);
    if (this.isHidden(line)) return this.rowOf(line);
    return this.rowOf(line) + this.subOf(line, col);
  }
}

// colAtVisual for columns from..to of a line, whose `from` is at screen column `v0`.
function colInRow(text, from, to, v0, target, tabSize) {
  let v = v0;
  for (let i = from; i < to; i++) {
    const c = text.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    const next = c === 9 ? v + tabSize - (v % tabSize) : v + (pair ? 2 : 1);
    if (target < (v + next) / 2) return i;
    v = next;
    if (pair) i++;
  }
  return to;
}

// The indent guides of lines first..last: for each, the screen column its text starts at.
// A blank line takes the smaller indent of the nearest lines with text above and below.
export function lineIndents(doc, first, last, tabSize) {
  const width = (i) => {
    const text = doc.line(i);
    let n = 0;
    while (n < text.length && (text[n] === " " || text[n] === "\t")) n++;
    return n === text.length ? -1 : visualCol(text, n, tabSize);
  };
  const own = [];
  for (let i = first; i <= last; i++) own.push(width(i));
  const near = (from, dir) => {
    for (let i = from, n = 0; i >= 0 && i < doc.lineCount && n < SCAN; i += dir, n++) {
      const w = i >= first && i <= last ? own[i - first] : width(i);
      if (w >= 0) return w;
    }
    return 0;
  };
  return own.map((w, k) => (w >= 0 ? w : Math.min(near(first + k - 1, -1), near(first + k + 1, 1))));
}

// UTF-8 bytes of a string.
export function utf8Length(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n++;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const sized = new WeakMap();

// The file's size on disk once saved, as UTF-8 with its own line ends; each block's bytes
// are kept, so a keystroke counts only the block it changed.
export function docBytes(doc) {
  let bytes = 0;
  for (const part of doc.blocks) {
    let n = sized.get(part);
    if (n === undefined) {
      n = 0;
      for (const line of part.lines) n += utf8Length(line);
      sized.set(part, n);
    }
    bytes += n;
  }
  return bytes + Math.max(0, doc.lineCount - 1) * doc.eol.length;
}

const crlf = new WeakMap();

// The line ends a status bar names: CRLF, LF, or Mixed when a file read with LF breaks
// still has lines ending in CR (editor/doc.js takes CRLF only when no LF stands alone).
// Each block's answer is kept, as docBytes keeps its bytes.
export function docEol(doc) {
  if (doc.eol === "\r\n") return "CRLF";
  const blocks = doc.blocks;
  for (let b = 0; b < blocks.length; b++) {
    const part = blocks[b];
    let has = crlf.get(part);
    if (has === undefined) {
      has = false;
      // The file's last line has no break after it: a CR there isn't a line end.
      const n = b === blocks.length - 1 ? part.lines.length - 1 : part.lines.length;
      for (let k = 0; k < n && !has; k++) has = part.lines[k].endsWith("\r");
      crlf.set(part, has);
    }
    if (has) return "Mixed";
  }
  return "LF";
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// Characters (code points) between two positions, for "N selected".
export function countChars(text) {
  let n = text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) n--;
  }
  return n;
}
