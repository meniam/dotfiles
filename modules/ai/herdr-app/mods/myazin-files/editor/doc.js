// UTF-16 offsets use LF internally. Each block owns line starts relative to
// its first character, so a keystroke shifts block headers, not every line.
const BLOCK = 128;

function block(lines) {
  const starts = [];
  let size = 0, widest = 0;
  for (const line of lines) {
    starts.push(size);
    size += line.length + 1;
    widest = Math.max(widest, line.length);
  }
  return { lines, starts, size, widest, pos: 0, first: 0 };
}

function partition(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += BLOCK) out.push(block(lines.slice(i, i + BLOCK)));
  return out;
}

function locate(items, value, field) {
  let lo = 0, hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((field ? items[mid][field] : items[mid]) <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export class Doc {
  constructor(text = "") {
    this.eol = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
    this.flat = text.split(this.eol);
    this.blocks = partition(this.flat);
    this.indexBlocks(0);
  }

  indexBlocks(from) {
    const prev = this.blocks[from - 1];
    let pos = prev ? prev.pos + prev.size : 0;
    let first = prev ? prev.first + prev.lines.length : 0;
    for (let i = from; i < this.blocks.length; i++) {
      const part = this.blocks[i];
      part.first = first;
      part.pos = pos;
      pos += part.size;
      first += part.lines.length;
    }
    this.lineCount = first;
    this.length = pos - 1;
    this.last = this.blocks[from];
    this.maxWidth = null;
  }

  get lines() {
    return this.flat ??= this.blocks.flatMap(part => part.lines);
  }

  widestLine() {
    return this.maxWidth ??= this.blocks.reduce((max, part) => Math.max(max, part.widest), 0);
  }

  atLine(i) {
    const part = this.last;
    if (i >= part.first && i < part.first + part.lines.length) return part;
    return this.last = this.blocks[locate(this.blocks, i, "first")];
  }

  line(i) {
    const part = this.atLine(i);
    return part.lines[i - part.first] ?? "";
  }

  lineStart(i) {
    const at = Math.max(0, Math.min(i, this.lineCount - 1));
    const part = this.atLine(at);
    return part.pos + part.starts[at - part.first];
  }

  lineEnd(i) {
    const at = Math.max(0, Math.min(i, this.lineCount - 1));
    return this.lineStart(at) + this.line(at).length;
  }

  lineAt(pos) {
    let part = this.last;
    if (pos < part.pos || pos >= part.pos + part.size)
      part = this.last = this.blocks[locate(this.blocks, pos, "pos")];
    return part.first + locate(part.starts, pos - part.pos);
  }

  lineCol(pos) {
    const line = this.lineAt(pos);
    return { line, col: pos - this.lineStart(line) };
  }

  posOf(line, col) {
    const at = Math.max(0, Math.min(line, this.lineCount - 1));
    return this.lineStart(at) + Math.max(0, Math.min(col, this.line(at).length));
  }

  clamp(pos) {
    return Math.max(0, Math.min(pos, this.length));
  }

  slice(from, to) {
    if (from >= to) return "";
    const a = this.lineCol(from), b = this.lineCol(to);
    if (a.line === b.line) return this.line(a.line).slice(a.col, b.col);
    const parts = [this.line(a.line).slice(a.col)];
    for (let i = a.line + 1; i < b.line; i++) parts.push(this.line(i));
    parts.push(this.line(b.line).slice(0, b.col));
    return parts.join("\n");
  }

  charAt(pos) {
    if (pos < 0 || pos >= this.length) return "";
    const { line, col } = this.lineCol(pos);
    const text = this.line(line);
    return col < text.length ? text[col] : "\n";
  }

  replace(from, to, text) {
    const a = this.lineCol(from), b = this.lineCol(to);
    const removed = this.slice(from, to);
    const joined = this.line(a.line).slice(0, a.col) + text.replace(/\r\n?/g, "\n") + this.line(b.line).slice(b.col);
    const left = locate(this.blocks, a.line, "first");
    let right = locate(this.blocks, b.line, "first");
    const start = this.blocks[left], end = this.blocks[right];
    const lines = start.lines.slice(0, a.line - start.first)
      .concat(joined.split("\n"), end.lines.slice(b.line - end.first + 1));
    if (lines.length < BLOCK / 2 && right + 1 < this.blocks.length)
      lines.push(...this.blocks[++right].lines);
    const parts = lines.length <= BLOCK * 2 ? [block(lines)] : partition(lines);
    if (parts.length === 1 && left === right) this.blocks[left] = parts[0];
    else this.blocks = this.blocks.slice(0, left).concat(parts, this.blocks.slice(right + 1));
    this.flat = null;
    this.indexBlocks(left);
    return removed;
  }

  text() {
    return this.lines.join(this.eol);
  }

  // Lezer reads the document through this, a line at a time.
  input() {
    const doc = this;
    return {
      length: doc.length,
      lineChunks: true,
      chunk(from) {
        const { line, col } = doc.lineCol(from);
        const text = doc.line(line);
        if (col >= text.length) return line < doc.lineCount - 1 ? "\n" : "";
        return text.slice(col);
      },
      read(from, to) {
        return doc.slice(from, to);
      },
    };
  }
}

// Tabs drawn as spaces: where a column of a line lands on screen, and back.
export function visualCol(text, col, tabSize) {
  // Without a tab a column is its own screen column: no walk along a long line.
  if (!text.includes("\t")) return col;
  let v = 0;
  for (let i = 0; i < col && i < text.length; i++) v = text[i] === "\t" ? v + tabSize - (v % tabSize) : v + 1;
  return v + Math.max(0, col - text.length);
}

// A surrogate pair (an emoji) is one character two columns wide: the answer never falls
// between its halves, where typing would split it.
export function colAtVisual(text, target, tabSize) {
  let v = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    const next = c === 9 ? v + tabSize - (v % tabSize) : v + (pair ? 2 : 1);
    // Past the middle of a character counts as after it, the way a click lands.
    if (target < (v + next) / 2) return i;
    v = next;
    if (pair) i++;
  }
  return text.length;
}

export function expandTabs(text, tabSize) {
  if (!text.includes("\t")) return text;
  // Pieces between tabs, joined once: QuickJS copies the string on every `+=`.
  const parts = text.split("\t");
  const out = [];
  let length = 0;
  for (let i = 0; i < parts.length; i++) {
    out.push(parts[i]);
    length += parts[i].length;
    if (i < parts.length - 1) {
      const n = tabSize - (length % tabSize);
      out.push(" ".repeat(n));
      length += n;
    }
  }
  return out.join("");
}
