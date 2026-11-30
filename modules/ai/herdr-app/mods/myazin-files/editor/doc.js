// doc.js: the text being edited, as an array of lines plus where each line starts.
// Positions are UTF-16 offsets into the text joined with "\n", the way Lezer and
// JavaScript strings count. A file with CRLF line ends is edited as "\n" and saved
// back with "\r\n".

export class Doc {
  constructor(text = "") {
    this.eol = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
    this.lines = (this.eol === "\r\n" ? text.split("\r\n") : text.split("\n"));
    this.starts = [];
    this.reindex(0);
  }

  // Recounts line starts from line `from` on; lines before it haven't moved.
  reindex(from) {
    const { lines, starts } = this;
    starts.length = lines.length;
    let pos = from === 0 ? 0 : starts[from - 1] + lines[from - 1].length + 1;
    for (let i = from; i < lines.length; i++) {
      starts[i] = pos;
      pos += lines[i].length + 1;
    }
    this.length = pos - 1;
  }

  get lineCount() {
    return this.lines.length;
  }

  line(i) {
    return this.lines[i] ?? "";
  }

  lineStart(i) {
    return this.starts[Math.max(0, Math.min(i, this.lines.length - 1))];
  }

  lineEnd(i) {
    const at = Math.max(0, Math.min(i, this.lines.length - 1));
    return this.starts[at] + this.lines[at].length;
  }

  // The line holding `pos`; a position on a line break belongs to the line it ends.
  lineAt(pos) {
    const { starts } = this;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  lineCol(pos) {
    const line = this.lineAt(pos);
    return { line, col: pos - this.starts[line] };
  }

  posOf(line, col) {
    const at = Math.max(0, Math.min(line, this.lines.length - 1));
    return this.starts[at] + Math.max(0, Math.min(col, this.lines[at].length));
  }

  clamp(pos) {
    return Math.max(0, Math.min(pos, this.length));
  }

  slice(from, to) {
    if (from >= to) return "";
    const a = this.lineCol(from);
    const b = this.lineCol(to);
    if (a.line === b.line) return this.lines[a.line].slice(a.col, b.col);
    const parts = [this.lines[a.line].slice(a.col)];
    for (let i = a.line + 1; i < b.line; i++) parts.push(this.lines[i]);
    parts.push(this.lines[b.line].slice(0, b.col));
    return parts.join("\n");
  }

  charAt(pos) {
    if (pos < 0 || pos >= this.length) return "";
    const { line, col } = this.lineCol(pos);
    return col < this.lines[line].length ? this.lines[line][col] : "\n";
  }

  // Replaces [from, to) with `text` and answers what was there.
  replace(from, to, text) {
    const a = this.lineCol(from);
    const b = this.lineCol(to);
    const removed = this.slice(from, to);
    const joined = this.lines[a.line].slice(0, a.col) + text.replace(/\r\n?/g, "\n") + this.lines[b.line].slice(b.col);
    const fresh = joined.split("\n");
    const count = b.line - a.line + 1;
    // splice with spread passes every line as an argument, which engines cap; a big paste
    // rebuilds the array instead.
    if (fresh.length < 2000) this.lines.splice(a.line, count, ...fresh);
    else this.lines = this.lines.slice(0, a.line).concat(fresh, this.lines.slice(b.line + 1));
    this.reindex(a.line);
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
        const text = doc.lines[line];
        if (col >= text.length) return line < doc.lines.length - 1 ? "\n" : "";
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

export function colAtVisual(text, target, tabSize) {
  let v = 0;
  for (let i = 0; i < text.length; i++) {
    const next = text[i] === "\t" ? v + tabSize - (v % tabSize) : v + 1;
    // Past the middle of a character counts as after it, the way a click lands.
    if (target < (v + next) / 2) return i;
    v = next;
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
