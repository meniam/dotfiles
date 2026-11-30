// layout.js: how a line of markdown looks in live mode. Marks hide or replace parts of the
// line (`**`, `#`, a link's address), and what's left wraps at a column. Positions in the line
// map to screen places and back, so the cursor and clicks still land on the text.
//
// Columns are character cells of the monospace code font: bold and italic take the same cell,
// so nothing here needs to measure text.

// Lays out `text` with `marks`, sorted and not overlapping: [{ from, to, text, kind }], columns
// in the line; `text: ""` hides the part, other text replaces it. Answers:
//   shown: what's drawn, one cell per UTF-16 unit, tabs as spaces
//   src:   for each cell of `shown`, the column it came from, or -1 for a replacement
//   kinds: for each cell, the mark's kind for replacements, else null (colour comes from runs)
//   xs:    for each column 0..text.length, the cell the cursor sits before there
//   rows:  [{ start, end, indent }] cell ranges, one per screen row; `indent` cells of space
//          go before a row: a list item's rows after the first start under its text
export function layoutLine(text, marks = [], wrap = Infinity, tabSize = 4) {
  const xs = new Array(text.length + 1);
  // The text comes in pieces, joined once: QuickJS, which runs the mod, copies a string on
  // every `+=`, and a long line done a character at a time took seconds.
  const parts = [];
  let length = 0;
  let plain = -1;
  const flush = (to) => {
    if (plain >= 0 && to > plain) parts.push(text.slice(plain, to));
    plain = -1;
  };
  const src = [];
  const kinds = [];
  let m = 0;
  let col = 0;
  while (col <= text.length) {
    const mark = marks[m];
    if (mark && mark.from === col && mark.to > col) {
      flush(col);
      // Inside a hidden or replaced part the cursor sits where the part starts.
      for (let c = col; c < mark.to; c++) xs[c] = length;
      // A rule runs across the row.
      const repl = mark.rule ? mark.text.repeat(Math.max(3, Math.min(Number.isFinite(wrap) ? wrap : 60, 60))) : mark.text;
      for (let i = 0; i < repl.length; i++) {
        src.push(-1);
        kinds.push(mark.kind ?? "meta");
      }
      parts.push(repl);
      length += repl.length;
      col = mark.to;
      m++;
      continue;
    }
    if (mark && mark.from < col) {
      m++;
      continue;
    }
    xs[col] = length;
    if (col === text.length) break;
    if (text.charCodeAt(col) === 9) {
      flush(col);
      const n = tabSize - (length % tabSize);
      for (let i = 0; i < n; i++) {
        src.push(col);
        kinds.push(null);
      }
      parts.push(" ".repeat(n));
      length += n;
    } else {
      if (plain < 0) plain = col;
      src.push(col);
      kinds.push(null);
      length++;
    }
    col++;
  }
  flush(Math.min(col, text.length));
  const shown = parts.join("");
  return { shown, src, kinds, xs, rows: wrapRows(shown, wrap, hangOf(shown, kinds, wrap)) };
}

// How far a line's wrapped rows are indented: up to where its text starts, past the indent,
// any quote bars, a list marker (`•`, `-`, `1.`) and a task box. As Obsidian and Typora show
// a list and an item's indented next line; none when that takes half the width.
const ITEM = /^[ \t]*(?:[│>] ?)*(?:(?:[-*+•]|\d{1,9}[.)]) +)?/;
function hangOf(shown, kinds, wrap) {
  let hang = ITEM.exec(shown)[0].length;
  if (hang >= shown.length) return 0;
  if (kinds[hang] === "task") {
    while (kinds[hang] === "task") hang++;
    while (shown[hang] === " ") hang++;
  } else if (/^\[[ xX]\] +/.test(shown.slice(hang))) hang += /^\[[ xX]\] +/.exec(shown.slice(hang))[0].length;
  return hang * 2 <= wrap ? hang : 0;
}

// Cuts `shown` into rows of at most `wrap` cells, after a space where there is one. A row's
// spaces at the cut stay on it, so the next row starts with text.
export function wrapRows(shown, wrap, hang = 0) {
  const full = Math.max(1, Math.floor(wrap));
  if (!(shown.length > full)) return [{ start: 0, end: shown.length, indent: 0 }];
  const rows = [];
  let start = 0;
  // Rows after the first are `hang` cells narrower, for their indent.
  let width = full;
  while (shown.length - start > width) {
    let cut = start + width;
    // Spaces just past the edge go with this row.
    while (cut < shown.length && shown[cut] === " ") cut++;
    if (cut === start + width) {
      let space = cut;
      while (space > start && shown[space - 1] !== " ") space--;
      if (space > start) cut = space;
    }
    if (cut >= shown.length) break;
    rows.push({ start, end: cut, indent: rows.length ? hang : 0 });
    start = cut;
    width = Math.max(1, full - hang);
  }
  rows.push({ start, end: shown.length, indent: rows.length ? hang : 0 });
  return rows;
}

// The row a cell is on: the last one starting at or before it.
export function rowOf(layout, x) {
  const { rows } = layout;
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rows[mid].start <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Where column `col` is: its row, and its cell within the row.
export function placeOf(layout, col) {
  const x = layout.xs[Math.max(0, Math.min(col, layout.xs.length - 1))];
  const row = rowOf(layout, x);
  return { row, x: x - layout.rows[row].start + (layout.rows[row].indent ?? 0) };
}

// The column nearest `x`, a fractional cell count into row `row`. Where hidden parts make
// several columns share a cell, the cursor goes next to the letter rather than the space:
// inside `**` before `bold` in ` **bold**`, and after it in `bold** `.
export function colAt(layout, row, x) {
  const { xs, rows, shown } = layout;
  const r = rows[Math.max(0, Math.min(row, rows.length - 1))];
  const last = r.end === rows[rows.length - 1].end;
  const target = r.start + Math.max(0, x - (r.indent ?? 0));
  let cell = -1;
  let dist = Infinity;
  for (let c = 0; c < xs.length; c++) {
    const cx = xs[c];
    if (cx < r.start) continue;
    // A cell where a row breaks belongs to the next row, except at the line's end.
    if (cx > r.end || (cx === r.end && !last)) break;
    if (Math.abs(cx - target) < dist) {
      dist = Math.abs(cx - target);
      cell = cx;
    }
  }
  if (cell < 0) return 0;
  const first = xs.indexOf(cell);
  let end = first;
  while (end + 1 < xs.length && xs[end + 1] === cell) end++;
  if (end === first) return first;
  const blank = (ch) => ch === undefined || ch === " ";
  if (blank(shown[cell - 1])) return end;
  if (blank(shown[cell])) return first;
  return target < cell ? first : end;
}

// Cell ranges a span of columns covers, per row: [{ row, from, to }], cells within the row.
export function spanRows(layout, fromCol, toCol) {
  const a = layout.xs[fromCol];
  const b = layout.xs[toCol];
  const out = [];
  for (let r = rowOf(layout, a); r < layout.rows.length; r++) {
    const row = layout.rows[r];
    if (row.start > b || (row.start === b && r > 0)) break;
    const from = Math.max(a, row.start);
    const to = Math.min(b, row.end);
    const indent = row.indent ?? 0;
    if (to > from) out.push({ row: r, from: from - row.start + indent, to: to - row.start + indent });
  }
  return out;
}
