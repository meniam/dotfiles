import { extOf } from "./kinds.js";

// CSV and TSV as rows of cells, for the table view (views/previews.js). RFC 4180 and the
// usual departures from it: a quoted cell may hold the delimiter, `""` for a quote and line
// breaks; CRLF, LF and lone CR all end a record; a quote inside an unquoted cell is text.
// An unterminated quote takes the rest of the text and marks the table `broken`.
//
// Parsing runs in steps (TableParse.step) so a large file never holds the UI thread for
// one long pass; the view takes a step of TABLE_STEP characters per tick (about 7 ms in
// Herdr for 12 KiB) and draws the rows parsed so far.
export const TABLE_STEP = 12 * 1024;

export const MAX_TABLE_ROWS = 200000;
export const MAX_TABLE_CELLS = 2000000;
export const MAX_TABLE_COLUMNS = 1000;
// What one cell shows at most; the file keeps the rest.
export const MAX_CELL_SHOWN = 400;
export const DELIMITERS = [",", ";", "\t", "|"];
export const DELIMITER_NAMES = { ",": "Comma", ";": "Semicolon", "\t": "Tab", "|": "Pipe" };

const QUOTE = 34;
const LF = 10;
const CR = 13;

// The delimiter a file's extension promises, or null when its text must decide.
export function delimiterFor(path) {
  const ext = extOf(path);
  if (ext === "tsv" || ext === "tab") return "\t";
  if (ext === "psv") return "|";
  return null;
}

// Counts each delimiter outside quotes on the first lines and picks the one that splits
// the most lines into the same number of cells. Comma wins ties and empty text.
export function sniffDelimiter(text, lines = 20) {
  const sample = String(text ?? "").slice(0, 64 * 1024).replace(/^\uFEFF/, "");
  let best = ",";
  let bestScore = 0;
  for (const delimiter of DELIMITERS) {
    const counts = [];
    let count = 0;
    let quoted = false;
    for (let i = 0; i < sample.length && counts.length < lines; i++) {
      const c = sample[i];
      if (c === '"') quoted = !quoted;
      else if (!quoted && c === delimiter) count++;
      else if (!quoted && (c === "\n" || c === "\r")) {
        if (c === "\r" && sample[i + 1] === "\n") i++;
        counts.push(count);
        count = 0;
      }
    }
    if (count) counts.push(count);
    const used = counts.filter((n) => n > 0);
    if (!used.length) continue;
    // Lines split alike, weighted by how many cells they make.
    const common = mode(used);
    const alike = used.filter((n) => n === common).length;
    const score = alike * 1000 + common;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

function mode(values) {
  const seen = new Map();
  let top = values[0];
  for (const v of values) {
    const n = (seen.get(v) ?? 0) + 1;
    seen.set(v, n);
    if (n > (seen.get(top) ?? 0)) top = v;
  }
  return top;
}

// One parse of one text. `rows` grows as `step` runs; `done` when the text is through or a
// limit was reached (`truncated`).
export class TableParse {
  constructor(text, delimiter, limits = {}) {
    // A UTF-8 byte order mark isn't part of the first cell (it hid a quoted header's quote).
    this.text = String(text ?? "").replace(/^\uFEFF/, "");
    this.delimiter = delimiter;
    this.code = delimiter.charCodeAt(0);
    this.maxRows = limits.maxRows ?? MAX_TABLE_ROWS;
    this.maxCells = limits.maxCells ?? MAX_TABLE_CELLS;
    this.maxColumns = limits.maxColumns ?? MAX_TABLE_COLUMNS;
    this.pos = 0;
    this.rows = [];
    this.cells = 0;
    this.columns = 0;
    this.done = this.text.length === 0;
    this.truncated = false;
    this.broken = false;
  }

  // Pause even in the middle of a huge row. Only complete records enter the view.
  step(budget = Infinity) {
    if (this.done) return true;
    const text = this.text;
    const end = text.length;
    const delim = this.code;
    const stop = Math.min(end, this.pos + budget);
    let pos = this.pos, row = this.partial ?? [];
    let start = this.start ?? 0, close = this.close ?? -1, escaped = this.escaped ?? false;
    while (pos < stop || (pos === end && (row.length || start < pos))) {
      // -1 means unquoted, -2 inside quotes, otherwise the closing quote's index.
      // End of input acts as the final record separator, including after a trailing delimiter.
      const c = pos === end ? LF : text.charCodeAt(pos);
      if (c === QUOTE && pos === start) {
        close = -2;
        pos++;
        continue;
      }
      if (pos === end && close === -2) {
        this.broken = true;
        close = end;
      }
      if (close === -2) {
        if (c === QUOTE) {
          if (text.charCodeAt(pos + 1) === QUOTE) {
            escaped = true;
            pos++;
          } else close = pos;
        }
        pos++;
        continue;
      }
      if (c !== delim && c !== LF && c !== CR) {
        pos++;
        continue;
      }
      if (row.length < this.maxColumns) {
        if (close < 0) row.push(text.slice(start, pos));
        else {
          const value = text.slice(start + 1, close);
          row.push((escaped ? value.replace(/""/g, '"') : value) + text.slice(close + 1, pos));
        }
      } else this.truncated = true;
      if (pos < end) pos += c === CR && text.charCodeAt(pos + 1) === LF ? 2 : 1;
      start = pos;
      close = -1;
      escaped = false;
      if (c !== delim) {
        this.addRow(row);
        row = [];
        if (this.done) break;
      }
    }
    if (this.done && pos < end) this.truncated = true;
    this.pos = pos;
    this.start = start;
    this.close = close;
    this.escaped = escaped;
    this.partial = row;
    this.done ||= pos >= end;
    return this.done;
  }

  addRow(row) {
    this.rows.push(row);
    this.cells += row.length;
    if (row.length > this.columns) this.columns = row.length;
    this.done = this.rows.length >= this.maxRows || this.cells >= this.maxCells;
  }
}

// The whole text at once, for tests and small inputs.
export function parseDelimited(text, delimiter, limits) {
  const parse = new TableParse(text, delimiter, limits);
  parse.step();
  return parse;
}

// What a cell shows on its one line: breaks as ↵, tabs as spaces, at most MAX_CELL_SHOWN.
export function cellText(value) {
  const text = value.length > MAX_CELL_SHOWN ? `${value.slice(0, MAX_CELL_SHOWN)}…` : value;
  return /[\r\n\t]/.test(text) ? text.replace(/\r\n|\r|\n/g, " ↵ ").replace(/\t/g, " ") : text;
}

export const MIN_COLUMN = 48;
export const MAX_COLUMN = 640;

// A column's starting width in pixels, from its widest cell among the first rows.
export function columnWidths(rows, columns, charWidth, sample = 200) {
  const widths = new Array(columns).fill(0);
  const count = Math.min(rows.length, sample);
  for (let r = 0; r < count; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length && c < columns; c++) {
      const n = Math.min(row[c].length, MAX_CELL_SHOWN);
      if (n > widths[c]) widths[c] = n;
    }
  }
  return widths.map((n) => clampWidth(Math.ceil((n + 2) * charWidth)));
}

export const clampWidth = (width) => Math.max(MIN_COLUMN, Math.min(MAX_COLUMN, Math.round(width)));

// The columns whose cells reach into [left, right) of the row, given their widths after a
// leading `offset`: { from, to }, to exclusive.
export function visibleColumns(widths, offset, left, right) {
  let x = offset;
  let from = widths.length;
  let to = widths.length;
  for (let c = 0; c < widths.length; c++) {
    const next = x + widths[c];
    if (from === widths.length && next > left) from = c;
    if (x >= right) {
      to = c;
      break;
    }
    x = next;
  }
  return { from: Math.min(from, to), to };
}
