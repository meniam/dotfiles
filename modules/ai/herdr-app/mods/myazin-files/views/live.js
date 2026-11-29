// live.js: the editor's live mode for markdown, in the spirit of Typora and Obsidian. Lines
// away from the cursor are drawn without their markup (editor/layout.js says what that looks
// like) and every line wraps at the edge. The line being edited shows its markdown as it is,
// so what's saved is exactly what was typed. Read-only, it is markdown's Preview.
//
// Lines differ in height: a heading is set larger, its row taller, and it has room above it.
// So places on screen are pixels from the top (`tops`), not row numbers.
//
// The editor (views/editor.js) asks here for geometry when `liveOn()` is true; its text,
// undo and saving don't change.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { colAt, layoutLine, placeOf, spanRows } from "../editor/layout.js";
import { Icon, codeSize } from "./ui.js";
import { REFERENCE, imageLine, parentOf } from "../files/model.js";
import { settings } from "herdr";

const TAB_SIZE = 4;
const PAD = 6;
const BAR = 3;
// Readable line length, as in Obsidian: at most this many cells, the column centred.
const MAX_CELLS = 88;
// Room above the first line, so the text doesn't start against the header.
export const LIVE_TOP = 16;
// A heading's size against the text's, by level.
const HEADING_SCALE = [1, 1.6, 1.4, 1.2, 1.1, 1, 1];
// Room above a heading, in rows of text.
const HEADING_GAP = 0.5;
// A code block's background reaches this far past the text on each side.
const CODE_INSET = 8;
const rowHeight = () => Math.round(codeSize() * 1.6);
const zoom = () => settings().zoom || 1;
// A line of pictures hides its text, so every column of it is one place, before the line.
const HIDE_ALL = (text) => [{ from: 0, to: text.length, text: "", kind: "meta" }];

export const liveMethods = {
  liveOn() {
    return Boolean(this.ed) && this.edLanguage === "markdown" && (this.edReadOnly || this.edLiveMode !== false);
  },

  toggleLive(cx) {
    this.edLiveMode = !this.liveOn();
    this.edLive = null;
    this.edScrollX = 0;
    this.revealCursor(true);
    cx.notify();
  },

  // Cells a row of text holds: the text area less its padding, no more than MAX_CELLS.
  liveWrap() {
    return Math.max(20, Math.min(MAX_CELLS, Math.floor((this.textWidth() - PAD * 2) / this.edCharW)));
  },

  // Where the text column starts in a row: its padding and half the room left over.
  liveLeft() {
    const room = this.textWidth() - PAD * 2 - this.liveWrap() * this.edCharW;
    return PAD + Math.max(0, Math.floor(room / 2));
  },

  // The lines shown as markdown: those the selection touches. While the pointer drags they
  // stay as they were when it went down, so the text doesn't shift under it.
  liveActive() {
    // The preview shows every line finished.
    if (this.edReadOnly) return [-1, -1];
    const ed = this.ed;
    const now = [ed.doc.lineAt(ed.from), ed.doc.lineAt(ed.to)];
    if (!this.edDrag) return now;
    this.edDrag.active ??= now;
    return this.edDrag.active;
  },

  // Every line's layout, size and top in pixels, rebuilt when the text, the tree, the width or
  // the lines being edited change. Unchanged lines keep their layout.
  //   lines[i]: { text, layout, info, scale, rowH, gap, height }
  //   tops[i]:  where line i starts, below LIVE_TOP; tops[count] is the whole height
  liveLayout() {
    const ed = this.ed;
    const doc = ed.doc;
    const syntax = this.edSyntax;
    const wrap = this.liveWrap();
    const base = rowHeight();
    const [a, b] = this.liveActive();
    this.edPicH ??= new Map();
    const key = `${ed.version}|${wrap}|${base}|${a}|${b}|${this.edPicV ?? 0}`;
    const old = this.edLive;
    if (old?.key === key && old.tree === syntax.tree) return old;
    const { marks, info } = syntax.markdown(doc);
    const count = doc.lineCount;
    const lines = new Array(count);
    const tops = new Float64Array(count + 1);
    const before = old?.lines ?? [];
    // Reference definitions, `[logo]: path`, for pictures that name one.
    const refs = new Map();
    for (let i = 0; i < count; i++) {
      const ref = REFERENCE.exec(doc.line(i));
      if (ref) refs.set(ref[1].toLowerCase(), ref[2]);
    }
    const folder = this.file ? parentOf(this.file.path) : "";
    // Each table's widest row, in cells, by its first line.
    const tableW = new Map();
    let y = 0;
    for (let i = 0; i < count; i++) {
      const about = info.get(i) ?? {};
      // The preview joins a paragraph's lines into one, which wraps at the column, as Rich
      // does. The others take no room: places in them are places in the first.
      const last = this.edReadOnly && about.join > i ? about.join : i;
      let text = doc.line(i);
      let joined = null;
      if (last > i) {
        text = doc.slice(doc.lineStart(i), doc.lineEnd(last)).replaceAll("\n", " ");
        joined = [];
        for (let j = i; j <= last; j++) {
          const off = doc.lineStart(j) - doc.lineStart(i);
          // A continuing line's indent goes, so the words meet with one space.
          const indent = j > i ? /^[ \t]*/.exec(doc.line(j))[0].length : 0;
          if (indent) joined.push({ from: off, to: off + indent, text: "", kind: "meta" });
          for (const m of marks.get(j) ?? []) if (m.from >= indent) joined.push({ ...m, from: m.from + off, to: m.to + off });
        }
      }
      const editing = i >= a && i <= b;
      // A line of nothing but pictures shows them, as Rich does, unless it's being edited.
      const pics = !editing && !joined && !about.code && /[!<]/.test(text) ? imageLine(text, refs, folder) : null;
      const own = editing ? null : joined ? joined : pics ? HIDE_ALL(text) : (marks.get(i) ?? null);
      const sig = own ? own.map((m) => `${m.from},${m.to},${m.text}`).join(";") : "";
      const scale = HEADING_SCALE[about.heading ?? 0];
      // A table's rows don't wrap: a wide table scrolls sideways instead (liveScrollTable).
      const cells = about.table ? Infinity : Math.max(10, Math.floor(wrap / scale));
      const prev = before[i];
      const layout = prev && prev.text === text && prev.sig === sig && prev.cells === cells ? prev.layout : layoutLine(text, own ?? [], cells, TAB_SIZE);
      const rowH = pics ? Math.max(base, Math.round(this.edPicH.get(text) ?? base)) : Math.round(base * scale);
      const gap = about.heading && i > 0 ? Math.round(base * HEADING_GAP) : 0;
      const tableHead = about.table ? (info.get(i - 1)?.table ? lines[i - 1].tableHead : i) : undefined;
      const line = { text, sig, cells, layout, info: about, scale, rowH, gap, pics, last, tableHead, height: gap + rowH * layout.rows.length };
      if (tableHead !== undefined) tableW.set(tableHead, Math.max(tableW.get(tableHead) ?? 0, layout.shown.length));
      lines[i] = line;
      tops[i] = y;
      y += line.height;
      for (let j = i + 1; j <= last; j++) {
        lines[j] = { head: i, text: "", layout: line.layout, info: {}, height: 0 };
        tops[j] = y;
      }
      i = last;
    }
    tops[count] = y;
    this.edLive = { key, tree: syntax.tree, lines, tops, height: y, tableW };
    return this.edLive;
  },

  // The line at `y` pixels below LIVE_TOP.
  liveLineAt(y) {
    const { tops } = this.liveLayout();
    let lo = 0;
    let hi = tops.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  },

  // The line, its row and the cell (fractional) at a point in the content: y below LIVE_TOP,
  // x from the text column's start. Null above the first line or below the last.
  liveSpot(x, y) {
    const live = this.liveLayout();
    if (y < 0 || y >= live.height) return null;
    const line = this.liveLineAt(y);
    const L = live.lines[line];
    const row = Math.max(0, Math.min(L.layout.rows.length - 1, Math.floor((y - live.tops[line] - L.gap) / L.rowH)));
    return { line, row, cell: (x + this.liveTableX(L)) / (this.edCharW * L.scale) };
  },

  // How far a table line is scrolled sideways, in pixels.
  liveTableX(L) {
    return L.tableHead === undefined ? 0 : (this.edTableX?.get(L.tableHead) ?? 0);
  },

  // A sideways wheel or swipe over a table scrolls that table. Answers whether it did.
  liveScrollTable(point, dx) {
    const live = this.liveLayout();
    const y = point.y + this.edScrollTop - LIVE_TOP;
    if (!dx || y < 0 || y >= live.height) return false;
    const L = live.lines[this.liveLineAt(y)];
    if (L.tableHead === undefined) return false;
    const max = Math.max(0, ((live.tableW.get(L.tableHead) ?? 0) + 1) * this.edCharW - this.liveWrap() * this.edCharW);
    this.edTableX ??= new Map();
    const next = Math.max(0, Math.min(max, this.liveTableX(L) - dx));
    if (next === this.liveTableX(L)) return false;
    this.edTableX.set(L.tableHead, next);
    return true;
  },

  livePosAt(point) {
    const ed = this.ed;
    const y = point.y + this.edScrollTop - LIVE_TOP;
    if (y < 0) return 0;
    const spot = this.liveSpot(point.x - this.gutterWidth() - this.liveLeft(), y);
    if (!spot) return ed.doc.length;
    return ed.doc.lineStart(spot.line) + colAt(this.liveLayout().lines[spot.line].layout, spot.row, spot.cell);
  },

  // The task box under a point, as markdown's info has it: { from, to, done }, or null.
  liveTaskAt(point) {
    const spot = this.liveSpot(point.x - this.gutterWidth() - this.liveLeft(), point.y + this.edScrollTop - LIVE_TOP);
    if (!spot) return null;
    const L = this.liveLayout().lines[spot.line];
    if (!L.info.task) return null;
    const cell = L.layout.rows[spot.row].start + Math.floor(spot.cell);
    return L.layout.kinds[cell] === "task" ? L.info.task : null;
  },

  // Ticks or clears a task. In the preview the file is saved at once, as Obsidian does.
  toggleTask(task, cx) {
    const ed = this.ed;
    ed.change(task.from, task.to, task.done ? "[ ]" : "[x]", { anchor: ed.anchor, head: ed.head });
    this.afterEdit(cx, false);
    if (this.edReadOnly) this.save(cx);
  },

  // The cursor's place: its line and row, its cell in the row, and in pixels its top and
  // height below LIVE_TOP and its x in the text column.
  livePlace(pos) {
    const ed = this.ed;
    const live = this.liveLayout();
    let { line, col } = ed.doc.lineCol(pos);
    if (live.lines[line].head !== undefined) {
      line = live.lines[line].head;
      col = pos - ed.doc.lineStart(line);
    }
    const L = live.lines[line];
    const place = placeOf(L.layout, col);
    return {
      line,
      row: place.row,
      x: place.x,
      px: place.x * this.edCharW * L.scale,
      y: live.tops[line] + L.gap + place.row * L.rowH,
      h: L.rowH,
    };
  },

  liveRevealCursor(center) {
    const place = this.livePlace(this.ed.head);
    const y = LIVE_TOP + place.y;
    let top = this.edScrollTop;
    if (center) top = y - this.edSize.height / 2;
    else if (place.y < top) top = place.y;
    else if (y + place.h > top + this.edSize.height) top = y + place.h - this.edSize.height;
    this.scrollTo(top, 0);
  },

  // Up and down: by one row of the screen, or by `step` rows of text for a page, keeping the
  // x the cursor started from.
  liveVertical(step, select) {
    const ed = this.ed;
    const here = this.livePlace(ed.head);
    const px = this.edGoal?.head === ed.head ? this.edGoal.px : here.px;
    const y = Math.abs(step) === 1 ? (step > 0 ? here.y + here.h : here.y - 1) : here.y + step * rowHeight();
    const spot = this.liveSpot(px, y);
    let pos;
    if (spot) pos = ed.doc.lineStart(spot.line) + colAt(this.liveLayout().lines[spot.line].layout, spot.row, spot.cell);
    else pos = y < 0 ? 0 : ed.doc.length;
    ed.setSelection(select ? ed.anchor : pos, pos);
    this.edGoal = { px, head: pos };
  },

  // The rows on screen, for views/editor.js to place at `top`.
  liveRows(v) {
    const { t, ed, runsFor, colors, focused, matches, bracket, hunks, charW, gutter, selection, size } = v;
    const live = this.liveLayout();
    const view = this.edScrollTop - LIVE_TOP;
    const firstLine = this.liveLineAt(Math.max(0, view));
    const lastLine = this.liveLineAt(Math.max(0, Math.min(live.height - 1, view + (this.edSize.height || 800))));
    // A joined paragraph on screen needs the colours of all its lines.
    const tail = live.lines[lastLine];
    const lastNeeded = tail.head !== undefined ? live.lines[tail.head].last : (tail.last ?? lastLine);
    const lineRuns = runsFor(firstLine, lastNeeded);
    const runsOf = (i) => {
      const L = live.lines[i];
      if (!(L.last > i)) return lineRuns[i - firstLine];
      const out = [];
      for (let j = i; j <= L.last; j++) {
        const off = ed.doc.lineStart(j) - ed.doc.lineStart(i);
        for (const run of lineRuns[j - firstLine] ?? []) out.push({ ...run, from: run.from + off, to: run.to + off });
      }
      return out;
    };
    const headLine = ed.doc.lineAt(ed.head);
    const selFrom = ed.from;
    const selTo = ed.to;
    const caretPlace = this.livePlace(ed.head);
    const left = this.liveLeft();
    const wrap = this.liveWrap();
    const codeBg = t.raised ?? t.surface;
    const [activeFrom, activeTo] = this.liveActive();
    const out = [];
    for (let i = firstLine; i <= lastLine; i++) {
      const L = live.lines[i];
      if (L.head !== undefined) continue;
      const runs = runsOf(i);
      const { text, layout, info, scale, rowH, gap } = L;
      const cw = charW * scale;
      // A scrolled table moves left under its column.
      const shift = this.liveTableX(L);
      const lx = left - shift;
      const table = L.tableHead !== undefined;
      // A table's text is cut at the column's edges.
      const clip = (row) => (table ? div().absolute().top(0).h_full().left(left).w(wrap * charW + 1).overflow_hidden().child(row) : row);
      const start = ed.doc.lineStart(i);
      const end = start + text.length;
      const active = i >= activeFrom && i <= activeTo;
      const cells = cellKinds(layout, text, runs, info);
      const box = (from, to, color, id, extra = 0) =>
        div()
          .id(id)
          .absolute()
          .top(0)
          .h_full()
          .left(lx + from * cw)
          .w(Math.max(1, (to - from) * cw + extra))
          .bg(color);
      // Boxes per row, bottom first: inline code, the selection, find matches, the bracket pair.
      const layers = layout.rows.map(() => []);
      const span = (a, b, color, id, extra = 0) => {
        const parts = spanRows(layout, a, b);
        parts.forEach((p, n) => layers[p.row].push(box(p.from, p.to, color, `${id}-${p.row}`, n === parts.length - 1 ? extra : 0)));
        return parts.length;
      };
      // A table scrolls under its column, and a background there would show past its edge.
      if (!info.code && !table)
        for (const run of runs ?? [])
          if (run.kind === "code") span(run.from, Math.min(run.to, text.length), codeBg, `ed-icode-${i}-${run.from}`);
      if (selFrom < selTo && selFrom <= end && selTo >= start && !(selTo === start && selFrom < start)) {
        const a = Math.max(selFrom, start) - start;
        const b = Math.min(selTo, end) - start;
        const more = selTo > end ? cw * 0.6 : 0;
        if (!span(a, b, selection, `ed-sel-${i}`, more) && more) {
          const p = placeOf(layout, a);
          layers[p.row].push(box(p.x, p.x, selection, `ed-sel-${i}-end`, more));
        }
      }
      for (let m = 0; m < matches.length; m++) {
        const hit = matches[m];
        if (hit.to < start) continue;
        if (hit.from > end) break;
        const current = hit.from === selFrom && hit.to === selTo;
        span(Math.max(hit.from, start) - start, Math.min(hit.to, end) - start, `${t.ansi3?.slice(0, 7)}${current ? "66" : "33"}`, `ed-match-${i}-${m}`);
      }
      if (bracket)
        for (const at of [bracket.from, bracket.to])
          if (at !== null && at >= start && at < end)
            span(at - start, at - start + 1, bracket.to === null ? `${t.ansi1?.slice(0, 7)}44` : (t.hover ?? selection), `ed-bracket-${i}-${at}`);
      // A code block's background: rounded where the block starts and ends.
      const codeTop = info.code && !live.lines[i - 1]?.info.code;
      const codeEnd = info.code && !live.lines[i + 1]?.info.code;
      const caretLine = i === headLine;
      if (gap) out.push(div().id(`ed-gap-${i}`).h(gap).w_full().flex_none());
      for (let r = 0; r < layout.rows.length; r++) {
        const { start: from, end: to } = layout.rows[r];
        const caret = caretLine && caretPlace.row === r && !this.edReadOnly;
        const task = layout.kinds.indexOf("task", from);
        out.push(
          h_flex()
            .id(`ed-row-${i}-${r}`)
            .h(rowH)
            .w_full()
            .flex_none()
            .when(caretLine && ed.empty && !this.edReadOnly && !info.code, (el) => el.bg(t.hover ?? t.surface))
            .child(
              div()
                .w(BAR)
                .h_full()
                .flex_none()
                .when(Boolean(hunks[i]), (el) => el.bg(hunks[i])),
            )
            .child(div().w(gutter - BAR).flex_none())
            .child(
              div()
                .id(`ed-text-${i}-${r}`)
                .relative()
                .flex_1()
                .h_full()
                .min_w(0)
                .overflow_hidden()
                .when(Boolean(info.code), (el) =>
                  el.child(
                    div()
                      .absolute()
                      .top(0)
                      .h_full()
                      .left(left - CODE_INSET)
                      .w(wrap * charW + CODE_INSET * 2)
                      .bg(codeBg)
                      .when(codeTop && r === 0, (el) => el.rounded_t(6))
                      .when(codeEnd && r === layout.rows.length - 1, (el) => el.rounded_b(6)),
                  ),
                )
                .children(layers[r])
                .when(Boolean(L.pics), (el) => el.child(this.livePictures(L, i, left, wrap * charW)))
                .when(!L.pics, (el) => el.child(clip(
                  h_flex()
                    .absolute()
                    .top(0)
                    .h_full()
                    .items_center()
                    .left(table ? -shift : lx)
                    .whitespace_nowrap()
                    .when(scale !== 1, (el) => el.text_size(size * scale))
                    .children(
                      segments(layout.shown, cells, from, to).map((s) =>
                        div()
                          .flex_none()
                          .whitespace_nowrap()
                          .text_color(info.done && !active && s.kind !== "task" ? t.dim : (colors[s.kind] ?? t.foreground))
                          .when(s.kind === "strong" || s.kind === "heading", (el) => el.font_bold())
                          .when(s.kind === "emphasis", (el) => el.italic())
                          .when(s.kind === "strike" || (info.done && !active && s.kind !== "task" && s.text.trim() !== ""), (el) => el.line_through())
                          // A click opens a link in the preview, so the pointer says so.
                          .when(s.kind === "link", (el) => el.underline().when(Boolean(this.edReadOnly), (el) => el.cursor_pointer()))
                          .child(s.text),
                      ),
                    ),
                )))
                .when(task >= from && task < to, (el) => el.child(TaskBox({ t, id: `ed-task-${i}`, done: info.task?.done, x: lx + (task - from) * cw, cw, rowH, accent: colors.link })))
                .when(caret, (el) =>
                  el.child(
                    div()
                      .id("ed-caret")
                      .absolute()
                      .top(rowH * 0.12)
                      .h(rowH * 0.76)
                      .w(2)
                      .left(lx + caretPlace.x * cw - 1)
                      .bg(focused ? t.foreground : t.dim),
                  ),
                ),
            ),
        );
      }
    }
    return { rows: out, top: LIVE_TOP + live.tops[firstLine] - this.edScrollTop };
  },
};

// ---- pictures ----

Object.assign(liveMethods, {
  // A line's pictures across the column, measured: when their height changes, the layout
  // makes the line that tall.
  livePictures(L, i, left, width) {
    const { pics, text } = L;
    return h_flex()
      .id(`ed-pics-${i}`)
      .absolute()
      .top(0)
      .left(left)
      .w(width)
      .flex_wrap()
      .gap(6)
      .items_center()
      .py(4)
      .on_size_change((next, cx) => {
        const height = Math.round(next.height / zoom());
        if (!height || Math.abs(height - (this.edPicH.get(text) ?? 0)) < 1) return;
        this.edPicH.set(text, height);
        this.edPicV = (this.edPicV ?? 0) + 1;
        cx.notify();
      })
      .children(pics.items.map((item, n) => this.previewImage(item, `ed-pic-${i}-${n}`, pics.items.length > 1)));
  },
});

// A task's box over the two cells markdown's `[ ]` became: empty, or filled and ticked.
function TaskBox({ t, id, done, x, cw, rowH, accent }) {
  const side = Math.round(Math.min(rowH * 0.6, cw * 1.8));
  return div()
    .id(id)
    .absolute()
    .top(Math.round((rowH - side) / 2))
    .left(x + Math.round((cw * 2 - side) / 2))
    .size(side)
    .rounded(4)
    .border_1()
    .border_color(done ? accent : t.dim)
    .when(Boolean(done), (el) => el.bg(accent).text_color(t.background.slice(0, 7)))
    .cursor_pointer()
    .flex()
    .items_center()
    .justify_center()
    .when(Boolean(done), (el) => el.child(Icon("check", Math.round(side * 0.8))));
}

// Each cell's colour name: a replacement's own, else the run its column is in. A quote's text
// is plain text, and a fence line, kept for the block's top and bottom, is quiet.
function cellKinds(layout, text, runs, info) {
  const byCol = new Array(text.length).fill(null);
  for (const run of runs ?? []) for (let c = run.from; c < run.to && c < text.length; c++) byCol[c] = run.kind;
  const kinds = layout.src.map((col, i) => {
    const kind = col < 0 ? layout.kinds[i] : byCol[col];
    if (info.fence && col >= 0) return "meta";
    if (info.quote && kind === "comment") return null;
    return kind;
  });
  // The space after a task's box goes with the box: a done task is struck from its first word.
  const box = kinds.lastIndexOf("task");
  if (box >= 0) for (let i = box + 1; i < kinds.length && layout.shown[i] === " "; i++) kinds[i] = "task";
  return kinds;
}

// Cells from..to as runs of one colour.
function segments(shown, cells, from, to) {
  const out = [];
  for (let i = from; i < to; i++) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === cells[i]) prev.text += shown[i];
    else out.push({ text: shown[i], kind: cells[i] });
  }
  return out;
}
