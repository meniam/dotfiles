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
import { Icon, codeSize, hairline } from "./ui.js";
import { LIVE_MAX_CHARS, REFERENCE, headingAnchor, imageLine, parentOf } from "../files/model.js";
import { appHome, exec, settings, theme } from "herdr";
import { isLight } from "../files/file-icons.js";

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
// A line of the live layout. Its `layout` (editor/layout.js) and `info` are worked out when
// first read, so a line that's folded away or far from the screen costs one small object.
class LiveLine {
  constructor(fields, make, infoOf) {
    this._make = make;
    this._infoOf = infoOf;
    Object.assign(this, fields);
  }
  get layout() {
    return (this._layout ??= this._make());
  }
  get info() {
    return (this._info ??= this._infoOf());
  }
  set info(value) {
    this._info = value;
  }
}

// A line away from the screen or folded away: a guessed height, and a layout made only if
// something asks, from `_src` (the marks and info of the layout it is in) and its index `i`.
// A later layout takes it over when its text is the same (liveLayout).
class FarLine {
  constructor(src, i, fields) {
    this._src = src;
    this.i = i;
    Object.assign(this, fields);
  }
  // Past `treeLen` the tree still describes the old text and its marks would land on the
  // wrong columns: such a line is laid out as plain text until the parse gets there.
  get layout() {
    const { marks, wrap, doc, treeLen } = this._src;
    return (this._layout ??= layoutLine(this.text, doc.lineEnd(this.i) <= treeLen ? (marks.get(this.i) ?? []) : [], Math.max(10, wrap), TAB_SIZE));
  }
  get info() {
    return (this._info ??= this._src.info.get(this.i) ?? {});
  }
  set info(value) {
    this._info = value;
  }
}

// Whether a paragraph's lines join into one in the preview (see liveLayout). Off: a file
// wrapped at 80 columns reads the same while edited and previewed.
const JOIN_PARAGRAPHS = false;

// Lines laid out exactly on each side of the screen; further ones get a guessed height.
const NEAR_LINES = 120;
// A callout that folds, `> [!note]-` or `+`: its sign.
const FOLD_SIGN = /^[ \t]*>[ \t]*\[![A-Za-z-]+(?:\|[^\]\n]*)?\]([+-])/;
// A quote's lines that may hold a callout that folds, `> > [!faq]-`: a quick test, then the title's own.
const NESTED_HINT = /\[![A-Za-z-]+(?:\|[^\]\n]*)?\][+-]/;
const NESTED_FOLD = /^[ \t]*((?:>[ \t]*)+)\[![A-Za-z-]+(?:\|[^\]\n]*)?\]([+-])/;
const QUOTE_DEPTH = /^[ \t]*(?:>[ \t]*)+/;
// What remembers that the callout titled on `line` was opened or closed by a click.
const foldKey = (doc, line) => `${line}:${doc.line(line)}`;
// How long a redraw may parse the text it shows, in ms.
const PARSE_SCREEN_MS = 20;
const rowHeight = () => Math.round(codeSize() * 1.6);
const zoom = () => settings().zoom || 1;
// A line of pictures hides its text, so every column of it is one place, before the line.
const HIDE_ALL = (text) => [{ from: 0, to: text.length, text: "", kind: "meta" }];

export const liveMethods = {
  liveOn() {
    return Boolean(this.ed) && this.edLanguage === "markdown" && this.ed.doc.length <= LIVE_MAX_CHARS && (this.edReadOnly || this.edLiveMode !== false);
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
    const old = this.edLive;
    // After an edit the tree still describes the text before it, so its marks land on the wrong
    // lines: a heading below loses its size and shows its #. Parse through the screen first,
    // briefly; the background parse does the rest.
    const bottom = (this.edScrollTop ?? 0) - LIVE_TOP + (this.edSize?.height || 800);
    let screenLast = 0;
    for (let hi = (old?.lines.length ?? 1) - 1; screenLast < hi; ) {
      const mid = (screenLast + hi + 1) >> 1;
      if (old.tops[mid] <= bottom) screenLast = mid;
      else hi = mid - 1;
    }
    // The first time there's no layout to ask: every line one row tall, at most.
    if (!old) screenLast = Math.ceil(bottom / rowHeight());
    const screenEnd = doc.lineEnd(Math.min(doc.lineCount - 1, screenLast + 40));
    // One try per moment: a render asks for the layout several times, and each try that runs
    // out of time would spend its budget again. The background parse redraws when it's there.
    // A heavy text (Syntax.step) waits for the background parse: its steps can't be cut short.
    // Until then the lines after the edit keep their layout (`moved` below).
    if (syntax.treeLen < screenEnd && !syntax.heavy && !(Date.now() - (this.edParseTried ?? 0) < 100)) {
      if (!syntax.ensure(screenEnd, PARSE_SCREEN_MS)) {
        this.edUncovered = screenEnd;
        this.edParseTried = Date.now();
      }
    }
    // Lines near the screen are laid out exactly; the rest take a height guessed from their
    // length until they come near. A long file then costs a frame what its screen does.
    const view = Math.max(0, (this.edScrollTop ?? 0) - LIVE_TOP);
    let screenFirst = 0;
    if (old)
      for (let hi = old.lines.length - 1; screenFirst < hi; ) {
        const mid = (screenFirst + hi + 1) >> 1;
        if (old.tops[mid] <= view) screenFirst = mid;
        else hi = mid - 1;
      }
    else screenFirst = Math.floor(view / base);
    const key = `${ed.version}|${wrap}|${base}|${a}|${b}|${this.edPicV ?? 0}|${this.edFoldV ?? 0}`;
    if (old?.key === key && old.tree === syntax.tree && old.nearFrom <= screenFirst && screenLast <= old.nearTo) return old;
    const nearFrom = Math.max(0, screenFirst - NEAR_LINES);
    const nearTo = screenLast + NEAR_LINES;
    const { marks, info, quotes } = syntax.markdown(doc);
    const count = doc.lineCount;
    const lines = new Array(count);
    const tops = new Float64Array(count + 1);
    const before = old?.lines ?? [];
    // Reference definitions, `[logo]: path`, for pictures that name one.
    // Read once per version of the text: a caret move needs them again, unchanged.
    if (this.edRefs?.ed !== ed || this.edRefs.version !== ed.version) {
      const found = new Map();
      for (let i = 0; i < count; i++) {
        const c = doc.line(i).charCodeAt(0);
        if (c !== 91 && c !== 32) continue;
        const ref = REFERENCE.exec(doc.line(i));
        if (ref) found.set(ref[1].toLowerCase(), ref[2]);
      }
      this.edRefs = { ed, version: ed.version, refs: found };
    }
    const refs = this.edRefs.refs;
    // Folded callouts as line ranges, read from their first line alone: what's folded away is
    // never worked out. [first, last] pairs, in order.
    const ranges = [];
    for (const block of quotes) {
      const sign = FOLD_SIGN.exec(doc.line(block.first))?.[1];
      if (sign && !(a <= block.last && b >= block.first) && (this.edFold?.get(foldKey(doc, block.first)) ?? sign === "-")) ranges.push([block.first, block.last]);
      // Callouts inside the quote, `> > [!faq]-`: found in its lines around the screen, so a
      // fold whose title is off the screen still hides its body.
      if (block.last >= nearFrom && block.first <= nearTo && NESTED_HINT.test(doc.slice(doc.lineStart(block.first), doc.lineEnd(block.last)))) {
        for (let n = block.first; n <= Math.min(block.last, nearTo); n++) {
          const m = NESTED_FOLD.exec(doc.line(n));
          if (!m) continue;
          const depth = m[1].split(">").length - 1;
          // A callout starts a quote of its own: the line before is outside it, one step less deep.
          const before = n === block.first ? 0 : (doc.line(n - 1).match(QUOTE_DEPTH)?.[0].split(">").length ?? 1) - 1;
          if (depth < 2 || before >= depth) continue;
          let end = n;
          while (end + 1 <= block.last && (doc.line(end + 1).match(QUOTE_DEPTH)?.[0].split(">").length ?? 1) - 1 >= depth) end++;
          if (!(a <= end && b >= n) && (this.edFold?.get(foldKey(doc, n)) ?? m[2] === "-")) ranges.push([n, end]);
        }
      }
    }
    // In order of where they start, and one inside another folded one goes: the pairs are
    // read by a pointer that only moves down.
    ranges.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
    const folds = [];
    const foldHeads = new Set();
    for (const [from, to] of ranges) {
      if (folds.length && from <= folds[folds.length - 1]) continue;
      folds.push(from, to);
      foldHeads.add(from);
    }
    let fold = 0;
    const folder = this.file ? parentOf(this.file.path) : "";
    // Mermaid diagrams drawn here, in this theme: lines up to `diagramTo` belong to one shown.
    const dark = !isLight(theme().background);
    let diagramTo = -1;
    // Each table's widest row, in cells, by its first line.
    const tableW = new Map();
    // Past treeLen the tree still describes the text before the edit, so its marks land on
    // the wrong lines. Until the parse gets there, a line past it whose text is as it was
    // keeps the layout it had, found `shift` lines up or down (`moved`). A heavy text waits
    // for a pause in typing to parse (Syntax.step), and its lines would jump all the while.
    const shift = old ? count - old.lines.length : 0;
    // Not after a fold, a picture's size, the width or the lines being edited changed: those
    // lines must be laid out again, and a line left by the caret must show its preview.
    const foldV = this.edFoldV ?? 0;
    const picV = this.edPicV ?? 0;
    const sameView = old && old.foldV === foldV && old.picV === picV && old.wrap === wrap && old.base === base;
    const moved = (i) => {
      if (!sameView || doc.lineStart(i) < syntax.treeLen || (i >= a && i <= b)) return null;
      if (i - shift >= old.a && i - shift <= old.b) return null;
      const j = i - shift;
      const prev = before[j];
      if (!(prev instanceof LiveLine) || prev.guessed || !prev._layout || prev._info?.mermaid) return null;
      const span = (prev.last ?? j) - j;
      const end = i + span;
      if (span < 0 || end >= count || (end >= a && i <= b)) return null;
      const text = span ? doc.slice(doc.lineStart(i), doc.lineEnd(end)).replaceAll("\n", " ") : doc.line(i);
      if (text !== prev.text) return null;
      const info = prev._info?.join !== undefined ? { ...prev._info, join: prev._info.join + shift } : prev._info;
      return Object.assign(Object.create(LiveLine.prototype), prev, {
        last: end,
        tableHead: prev.tableHead === undefined ? undefined : prev.tableHead + shift,
        info,
      });
    };
    // What far lines lay themselves out from when asked (FarLine), and this layout's mark on
    // the ones it took over, so none is taken twice.
    const src = { marks, info, wrap, doc, treeLen: syntax.treeLen };
    const stamp = {};
    const fresh = !old || old.tree !== syntax.tree || old.version !== ed.version;
    let y = 0;
    for (let i = 0; i < count; i++) {
      while (fold < folds.length && folds[fold + 1] < i) fold += 2;
      const kept_ = moved(i);
      if (kept_) {
        lines[i] = kept_;
        tops[i] = y;
        y += kept_.height;
        if (kept_.tableHead !== undefined && !kept_.hidden) tableW.set(kept_.tableHead, Math.max(tableW.get(kept_.tableHead) ?? 0, kept_._layout.shown.length));
        for (let j = i + 1; j <= kept_.last; j++) {
          lines[j] = { head: i, text: "", layout: kept_._layout, info: {}, height: 0 };
          tops[j] = y;
        }
        i = kept_.last;
        continue;
      }
      // Inside a folded callout: no room, and nothing worked out until something asks. Away
      // from the screen: a height guessed from the length, made right when it comes near.
      const folded_ = fold < folds.length && i > folds[fold] && i <= folds[fold + 1];
      // A selection's ends stay exact wherever they are; its middle away from the screen is
      // guessed like any line there, or Cmd-A would lay out the whole file in one frame.
      const far = !folded_ && (i < nearFrom || i > nearTo || doc.lineStart(i) >= syntax.treeLen) && i !== a && i !== b;
      if (folded_ || far) {
        const text = doc.line(i);
        // The line as it was, here or `shift` lines away, taken over rather than made again:
        // a keystroke in a long file otherwise made an object for each of its lines.
        let prev = before[i];
        if (!(prev?.text === text)) prev = before[i - shift];
        if (prev instanceof FarLine && prev.text === text && prev._stamp !== stamp && prev.hidden === folded_ && prev.guessed === far && prev.wrap === wrap && prev.base === base) {
          prev._stamp = stamp;
          prev.i = i;
          prev.last = i;
          prev._src = src;
          // What the tree says about it may have changed, and with it the layout: made again
          // where the tree has the new text. Past treeLen the tree is old, and the layout the
          // line had before the edit is the right one still.
          if (fresh) {
            prev._info = undefined;
            if (doc.lineEnd(i) <= syntax.treeLen) prev._layout = undefined;
          }
          lines[i] = prev;
          tops[i] = y;
          y += prev.height;
          continue;
        }
        const heading = far && text.charCodeAt(0) === 35 && /^#{1,6} /.exec(text);
        const scale = heading ? HEADING_SCALE[heading[0].length - 1] : 1;
        const guess = far ? Math.round(base * scale) * Math.max(1, Math.ceil((text.length * scale) / wrap)) : 0;
        const line = new FarLine(src, i, { text, sig: null, cells: 0, scale: 1, rowH: base, gap: 0, pics: null, hidden: folded_, guessed: far, last: i, height: guess, wrap, base });
        line._stamp = stamp;
        if ((!fresh || doc.lineEnd(i) > syntax.treeLen) && prev && prev.text === text && prev._layout) line._layout = prev._layout;
        lines[i] = line;
        tops[i] = y;
        y += guess;
        continue;
      }
      const about = info.get(i) ?? {};
      // With JOIN_PARAGRAPHS a paragraph's lines join into one, which wraps at the column, as
      // Rich does; the others take no room, places in them are places in the first. Off, the
      // preview keeps the file's line breaks, as Obsidian does and as editing shows them.
      const last = JOIN_PARAGRAPHS && about.join > i && !(about.join >= a && i <= b) ? about.join : i;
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
      // A line of nothing but pictures shows them, as Rich does; being edited, it shows its
      // text and the pictures under it. Pictures on another machine can't be read from here.
      const found = !this.file?.on && !joined && !about.code && !about.comments && /[!<]/.test(text) ? imageLine(text, refs, folder) : null;
      // A ```mermaid block shows its picture once drawn, unless a line of it is being edited.
      const diagram = about.mermaid && !(a <= about.mermaid.last && b >= i) ? this.liveDiagram(about.mermaid.source, dark) : null;
      if (diagram) diagramTo = about.mermaid.last;
      const inDiagram = !diagram && i <= diagramTo;
      const pics = editing ? null : (diagram ?? found);
      const below = editing ? found : null;
      // Their height, measured, by what they show rather than the text, so typing doesn't reset it.
      const picKey = (diagram ?? found) ? (diagram ?? found).items.map((item) => item.url ?? item.path ?? item.alt).join("\n") : null;
      // A line of nothing but HTML tags (`</details>`, a comment) takes no room.
      // A folded callout shows only its title.
      const folded = Boolean(about.callout?.head) && foldHeads.has(i);
      const hidden = inDiagram || (Boolean(about.bare) && !editing && !pics);
      const own = editing ? null : joined ? joined : pics ? HIDE_ALL(text) : (marks.get(i) ?? null);
      const sig = own ? own.map((m) => `${m.from},${m.to},${m.text}`).join(";") : "";
      const scale = HEADING_SCALE[about.heading ?? 0];
      // A table's rows don't wrap: a wide table scrolls sideways instead (liveScrollTable).
      const cells = about.table ? Infinity : Math.max(10, Math.floor(wrap / scale));
      const prev = before[i];
      const kept = prev && prev.text === text && prev.sig === sig && prev.cells === cells;
      // A hidden line (in a folded callout, under a diagram) is laid out only if something asks:
      // a big transcript folded away costs nothing.
      // A kept layout a hidden line never made stays unmade.
      const made = kept ? prev._layout : undefined;
      const layout = made ?? (hidden ? null : layoutLine(text, own ?? [], cells, TAB_SIZE));
      const picH = diagram || found ? Math.max(base, Math.round(this.edPicH.get(picKey) ?? base)) : 0;
      const rowH = pics ? picH : Math.round(base * scale);
      const gap = about.heading && i > 0 && !about.callouts ? Math.round(base * HEADING_GAP) : 0;
      const tableHead = about.table ? (info.get(i - 1)?.table ? (lines[i - 1].tableHead ?? i) : i) : undefined;
      const belowH = below ? picH : 0;
      const height = hidden ? 0 : gap + rowH * layout.rows.length + belowH;
      const line = new LiveLine(
        { text, sig, cells, info: about, scale, rowH, gap, pics, below, belowH, picKey, hidden, folded, last, tableHead, height },
        () => layoutLine(text, own ?? [], cells, TAB_SIZE),
        null,
      );
      if (layout) line._layout = layout;
      if (tableHead !== undefined && !hidden) tableW.set(tableHead, Math.max(tableW.get(tableHead) ?? 0, layout.shown.length));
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
    // Lines that were guessed and are now exact change height: the line at the top of the
    // screen keeps its place, so nothing moves under the reader.
    if (old && old.version === ed.version && view > 0 && screenFirst < count) {
      const want = tops[screenFirst] + (view - old.tops[screenFirst]);
      if (Math.abs(want - view) >= 1) this.edScrollTop = want + LIVE_TOP;
    }
    this.edLive = { key, version: ed.version, tree: syntax.tree, lines, tops, height: y, tableW, nearFrom, nearTo, a, b, foldV, picV, wrap, base };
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

  // A link within the file: `#heading`, or a footnote and its note, which lead to each other.
  // Moves there and answers true; false for a link elsewhere.
  liveFollow(url, cx) {
    const ed = this.ed;
    const doc = ed.doc;
    let pos = -1;
    const note = /^footnote(-back)?:(.*)$/.exec(url);
    if (note) pos = this.edSyntax.footnoteAt(doc, note[2], Boolean(note[1]));
    else if (url.startsWith("#")) {
      let anchor = url.slice(1);
      try {
        anchor = decodeURIComponent(anchor);
      } catch {}
      anchor = anchor.toLowerCase();
      const { info } = this.edSyntax.markdown(doc);
      const seen = new Map();
      for (let i = 0; i < doc.lineCount && pos < 0; i++) {
        if (!info.get(i)?.heading) continue;
        const base = headingAnchor(doc.line(i).replace(/^ {0,3}#{1,6}\s+/, "").replace(/\s+#+\s*$/, ""));
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        if ((n ? `${base}-${n}` : base) === anchor) pos = doc.lineStart(i);
      }
    } else return false;
    if (pos >= 0) {
      ed.setSelection(pos);
      this.edGoal = null;
      this.liveRevealCursor(true);
      cx.notify();
    }
    return true;
  },

  // Whether the callout titled on line `head` is folded: as its `-` or `+` says until a click
  // turns it, and never while a line of it is being edited.
  liveFolded(head, info, a, b) {
    const callout = info.get(head)?.callout;
    if (!callout?.fold || (a <= callout.last && b >= head)) return false;
    return this.edFold?.get(foldKey(this.ed.doc, head)) ?? callout.fold === "-";
  },

  // The title line of a foldable callout under a point, or -1. In the preview its whole title
  // takes the click; while editing, only the chevron after it, so the title can be edited.
  liveFoldAt(point) {
    const spot = this.liveSpot(point.x - this.gutterWidth() - this.liveLeft(), point.y + this.edScrollTop - LIVE_TOP);
    if (!spot) return -1;
    const L = this.liveLayout().lines[spot.line];
    if (!L.info.callout?.head || !L.info.callout.fold || spot.row !== 0) return -1;
    if (this.edReadOnly) return spot.line;
    const [a, b] = this.liveActive();
    if (spot.line >= a && spot.line <= b) return -1;
    return spot.cell >= L.layout.rows[0].end - L.layout.rows[0].start ? spot.line : -1;
  },

  toggleFold(head, cx) {
    const [a, b] = this.liveActive();
    const folded = this.liveFolded(head, this.edSyntax.markdown(this.ed.doc).info, a, b);
    this.edFold ??= new Map();
    this.edFold.set(foldKey(this.ed.doc, head), !folded);
    this.edFoldV = (this.edFoldV ?? 0) + 1;
    cx.notify();
  },

  // The task box under a point, as markdown's info has it: { from, to, done }, or null.
  liveTaskAt(point) {
    const spot = this.liveSpot(point.x - this.gutterWidth() - this.liveLeft(), point.y + this.edScrollTop - LIVE_TOP);
    if (!spot) return null;
    const L = this.liveLayout().lines[spot.line];
    if (!L.info.task || L.info.task.status) return null;
    const row = L.layout.rows[spot.row];
    const cell = row.start + Math.floor(spot.cell - (row.indent ?? 0));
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
    // A line's colours, kept on the line per tree: they change only with the tree, and the
    // same array each frame lets its cell colours be kept too (cellKinds below).
    const tree = this.edSyntax.tree;
    // Colours are asked for by runs of shown lines (a joined paragraph's lines with it): one
    // range from the first line to the last would colour every line a folded callout hides
    // between them, and one ask per line walks a long table's rows from its top each time.
    const tail = live.lines[lastLine];
    const lastNeeded = tail.head !== undefined ? live.lines[tail.head].last : (tail.last ?? lastLine);
    const spans = [];
    for (let i = firstLine; i <= lastNeeded; i++) {
      const L = live.lines[i];
      if (L.hidden || L._runsTree === tree) continue;
      const end = Math.max(i, L.last ?? i);
      const span = spans[spans.length - 1];
      if (span && span.to >= i - 1) span.to = Math.max(span.to, end);
      else spans.push({ from: i, to: end, runs: null });
    }
    const runsAt = (j) => {
      const span = spans.find((x) => x.from <= j && j <= x.to);
      if (!span) return runsFor(j, j)[0];
      span.runs ??= runsFor(span.from, span.to);
      return span.runs[j - span.from];
    };
    const runsOf = (i) => {
      const L = live.lines[i];
      if (L._runsTree === tree) return L._runs;
      const last = Math.max(i, L.last ?? i);
      let out = runsAt(i);
      if (last > i) {
        out = [];
        for (let j = i; j <= last; j++) {
          const off = ed.doc.lineStart(j) - ed.doc.lineStart(i);
          for (const run of runsAt(j) ?? []) out.push({ ...run, from: run.from + off, to: run.to + off });
        }
      }
      L._runs = out;
      L._runsTree = tree;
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
      if (L.head !== undefined || L.hidden) continue;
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
      // Each cell's colour, worked out once per line and tree rather than on every frame.
      if (L._cellsTree !== this.edSyntax.tree || L._cellsRuns !== runs) {
        L._cells = cellKinds(layout, text, runs, info);
        L._cellsTree = this.edSyntax.tree;
        L._cellsRuns = runs;
      }
      const cells = L._cells;
      const callout = info.callout ? calloutColor(t, info.callout.color) : null;
      // A table wider than the column fades at a cut edge, so it shows there's more.
      const tableMore = table ? Math.max(0, ((live.tableW.get(L.tableHead) ?? 0) + 1) * charW - wrap * charW) : 0;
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
      // `==text==`: a background under the text, its marks gone.
      if (info.hl && !table) for (const h of info.hl) span(h.from, Math.min(h.to, text.length), highlightColor(t, h.color), `ed-hl-${i}-${h.from}`);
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
      // Only the rows on screen: a line of a hundred thousand characters wraps into a thousand
      // rows, and drawing them all took a third of a second a frame. Rows above the screen
      // become one spacer, so those below keep their places.
      const rowsTop = live.tops[i] + gap;
      const rFirst = Math.max(0, Math.min(layout.rows.length, Math.floor((view - rowsTop) / rowH)));
      const rLast = Math.min(layout.rows.length, Math.max(rFirst, Math.ceil((view + (this.edSize.height || 800) - rowsTop) / rowH)));
      if (rFirst > 0) out.push(div().id(`ed-skip-${i}`).h(rFirst * rowH).w_full().flex_none());
      const taskAt = layout.kinds.indexOf("task");
      for (let r = rFirst; r < rLast; r++) {
        const { start: from, end: to } = layout.rows[r];
        // A table row's columns in view, with a couple to spare at each side.
        const seenFrom = table ? Math.max(from, from + Math.floor(shift / cw) - 2) : from;
        const seen = { from: seenFrom, to: table ? Math.min(to, seenFrom + Math.ceil((wrap * charW) / cw) + 4) : to };
        const caret = caretLine && caretPlace.row === r && !this.edReadOnly;
        const task = taskAt;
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
                .when(Boolean(hunks(i)), (el) => el.bg(hunks(i))),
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
                // A foldable callout's title takes a click in the preview, so the pointer says so.
                .when(Boolean(info.callout?.head && info.callout.fold && this.edReadOnly) && r === 0, (el) => el.cursor_pointer())
                .when(Boolean(info.code) && !L.pics, (el) =>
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
                .children(calloutBoxes(t, L, i, r, left, wrap * charW, cw))
                .children(layers[r])
                .when(Boolean(L.pics), (el) => el.child(this.livePictures(L, i, left, wrap * charW)))
                .when(!L.pics, (el) => el.child(clip(
                  h_flex()
                    .absolute()
                    .top(0)
                    .h_full()
                    .items_center()
                    .left(table ? -shift + (seen.from - from) * cw : lx + (layout.rows[r].indent ?? 0) * cw)
                    .whitespace_nowrap()
                    // A table's lines, drawn rather than typed so they meet across rows.
                    .when(table, (el) => el.children(tableLines(layout.shown, cells, from, to, seen, cw, t.dim)))
                    .when(scale !== 1, (el) => el.text_size(size * scale))
                    .children(
                      (table ? segments(tableText(layout.shown, cells, seen.from, seen.to), cells.slice(seen.from, seen.to), 0, seen.to - seen.from) : segments(layout.shown, cells, from, to)).map((s) =>
                        div()
                          .flex_none()
                          .whitespace_nowrap()
                          .text_color(info.done && !active && s.kind !== "task" ? t.dim : s.kind === "callout" ? callout : (colors[s.kind] ?? t.foreground))
                          .when(s.kind === "strong" || s.kind === "heading" || s.kind === "callout", (el) => el.font_bold())
                          .when(s.kind === "emphasis", (el) => el.italic())
                          .when(s.kind === "strike" || (info.done && !active && s.kind !== "task" && s.text.trim() !== ""), (el) => el.line_through())
                          // A click opens a link in the preview, so the pointer says so.
                          // While editing, Cmd held makes a click open it.
                          .when(s.kind === "link", (el) => el.underline().when(Boolean(this.edReadOnly || this.edCmd), (el) => el.cursor_pointer()))
                          .child(s.text),
                      ),
                    ),
                )))
                .when(table && shift > 0, (el) => el.children(Fade({ t, x: left, side: "left" })))
                .when(table && shift < tableMore - 1, (el) => el.children(Fade({ t, x: left + wrap * charW, side: "right" })))
                // A callout that folds (`[!note]-` or `+`): a chevron after its title.
                .when(Boolean(info.callout?.fold) && r === 0 && !active, (el) =>
                  el.child(
                    div()
                      .absolute()
                      .top(Math.round(rowH * 0.2))
                      .left(lx + (layout.rows[0].end - from + 0.5) * cw)
                      .text_color(callout)
                      .cursor_pointer()
                      .child(Icon(L.folded ? "chevron-right" : "chevron-down", Math.round(rowH * 0.6))),
                  ),
                )
                .when(Boolean(info.callout?.icon) && r === 0 && !active, (el) => {
                  const at = layout.kinds.indexOf("callout");
                  return at < 0 ? el : el.child(CalloutIcon({ icon: info.callout.icon, color: callout, x: lx + (at - from) * cw, cw, rowH }));
                })
                .when(task >= from && task < to, (el) => el.child(TaskBox({ t, id: `ed-task-${i}`, done: info.task?.done, status: info.task?.status, x: lx + (task - from) * cw, cw, rowH, accent: colors.link, locked: false })))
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
      // The pictures of a line being edited, under its text.
      if (L.below && rLast === layout.rows.length)
        out.push(
          h_flex()
            .id(`ed-below-${i}`)
            .h(L.belowH)
            .w_full()
            .flex_none()
            .child(div().w(gutter).flex_none())
            .child(div().relative().flex_1().h_full().min_w(0).overflow_hidden().child(this.livePictures({ ...L, pics: L.below }, i, left, wrap * charW))),
        );
    }
    return { rows: out, top: LIVE_TOP + live.tops[firstLine] - this.edScrollTop };
  },
};

// ---- pictures ----

// Mermaid diagrams become PNGs by `mmdc` (@mermaid-js/mermaid-cli), in Chrome when it's
// installed, kept in the viewer's picture cache by a hash of the source and the theme.
const DIAGRAMS = "mods/myazin-files/.cache";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DRAW_DIAGRAM = `out="$1"; src="$2"; theme="$3"
[ -s "$out" ] && exit 0
command -v mmdc >/dev/null 2>&1 || { echo "mmdc isn't installed: npm i -g @mermaid-js/mermaid-cli" >&2; exit 3; }
in="\${out%.png}.mmd"; cfg="\${out%.png}.json"
printf '%s' "$src" > "$in"
set --
if [ -x "${CHROME}" ]; then printf '{"executablePath":"%s"}' "${CHROME}" > "$cfg"; set -- -p "$cfg"; fi
mmdc -q -i "$in" -o "$out" -t "$theme" -b transparent -s 2 "$@" >/dev/null; code=$?
rm -f "$in" "$cfg"; exit $code`;
function hashOf(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

Object.assign(liveMethods, {
  // A diagram's picture for the layout, as a line of pictures: { items: [{ url, alt }] }, or
  // null while it can't be shown (it failed: the code shows instead). The first ask queues it.
  liveDiagram(source, dark) {
    if (this.file?.on || source.length > 24000 || /(?:https?:|file:|data:|\/\/|%%\{|<img|^\s*---|\bclick\s|\bimg\s*:)/im.test(source)) return null;
    const key = `mermaid:${hashOf(`${dark ? "dark" : "light"}\n${source}`)}`;
    this.markdownShown ??= new Map();
    this.markdownCopies ??= new Map();
    if (this.markdownShown.get(key) === false) return null;
    if (!this.markdownShown.has(key)) {
      this.edDiagrams ??= new Map();
      if (!this.edDiagrams.has(key)) this.edDiagrams.set(key, { source, dark });
    }
    return { items: [{ url: key, alt: "diagram" }] };
  },

  // Draws the queued diagrams one at a time; the editor's timer calls it.
  drawDiagrams(cx) {
    if (this.edDrawing || !this.edDiagrams?.size) return;
    const [key, { source, dark }] = this.edDiagrams.entries().next().value;
    this.edDrawing = true;
    const copy = `${DIAGRAMS}/${key.replace(":", "-")}.png`;
    cx.spawn(async (cx) => {
      const result = await exec("/bin/sh", ["-c", DRAW_DIAGRAM, "diagram", `${appHome()}/${copy}`, source, dark ? "dark" : "default"], { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e) }));
      this.edDrawing = false;
      this.edDiagrams.delete(key);
      if (result.code === 0) this.markdownCopies.set(key, copy);
      else console.warn(`myazin-files: diagram not drawn: ${result.stderr?.trim().split("\n").pop() ?? result.code}`);
      this.markdownShown.set(key, result.code === 0);
      this.edLive = null;
      cx.notify();
    });
  },

  // A line's pictures across the column, measured: when their height changes, the layout
  // makes the line that tall.
  livePictures(L, i, left, width) {
    const { pics, picKey } = L;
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
        if (!height || Math.abs(height - (this.edPicH.get(picKey) ?? 0)) < 1) return;
        this.edPicH.set(picKey, height);
        this.edPicV = (this.edPicV ?? 0) + 1;
        cx.notify();
      })
      .children(pics.items.map((item, n) => this.previewImage(item, `ed-pic-${i}-${n}`, pics.items.length > 1)));
  },
});

const TASK_SIGNS = {
  "/": { icon: "chevron-right", color: "ansi3" },
  ">": { icon: "chevron-right", color: "ansi6" },
  "?": { icon: "circle-help", color: "ansi5" },
  "-": { icon: "close", color: "dim" },
  "!": { icon: "triangle-alert", color: "ansi1" },
};

// A `==highlight==`'s background: its colour at about a quarter strength.
const HIGHLIGHT_COLORS = { red: ["ansi1", "#f38ba8"], orange: [null, "#fab387"], yellow: ["ansi3", "#f9e2af"], green: ["ansi2", "#a6e3a1"], blue: ["ansi4", "#89b4fa"], purple: ["ansi5", "#cba6f7"], pink: [null, "#f5c2e7"] };
function highlightColor(t, name) {
  const [slot, fallback] = HIGHLIGHT_COLORS[name] ?? HIGHLIGHT_COLORS.pink;
  return `${(slot && t[slot] ? t[slot] : fallback).slice(0, 7)}44`;
}

// The boxes of the callouts a line is in, outermost first, as one row of it shows them: a fill
// for a plain callout, a frame for `|outline`, a frame in the border colour for `|plain`. The
// sides are on every row; the top is on the callout's first row, the bottom on its last
// (the title row when it is folded), and a nested box steps in by the cells of its own mark.
function calloutBoxes(t, L, i, r, left, width, cw) {
  const stack = L.info.callouts;
  if (!stack) return [];
  const rows = L.layout.rows.length;
  const folded = L.folded ? L.info.callout?.last : -1;
  return stack.map((e, n) => {
    const color = e.color ? calloutColor(t, e.color) : (t.border ?? t.dim);
    const lead = e.lead;
    const top = e.top && r === 0;
    const end = (e.end || (folded >= 0 && folded >= e.lastLine)) && r === rows - 1;
    const box = div()
      .id(`ed-callout-${i}-${n}-${r}`)
      .absolute()
      .top(0)
      .h_full()
      .left(left - CODE_INSET + Math.round(lead * cw))
      .w(width + CODE_INSET * 2 - Math.round(lead * cw) - e.level * 4)
      .when(top, (el) => el.rounded_t(6))
      .when(end, (el) => el.rounded_b(6));
    if (e.variant === "fill") return box.bg(`${color}1f`);
    // A frame over the page's own colour: a nested one would show the box around it through.
    return box
      .border_color(color)
      .border_l(hairline())
      .border_r(hairline())
      .when(top, (el) => el.border_t(hairline()))
      .when(end, (el) => el.border_b(hairline()))
      .when(n > 0, (el) => el.bg(t.background));
  });
}

// Obsidian's callout colours, from the theme's terminal colours.
const CALLOUT_COLORS = { blue: "ansi4", cyan: "ansi6", green: "ansi2", yellow: "ansi3", red: "ansi1", purple: "ansi5" };
function calloutColor(t, name) {
  return (t[CALLOUT_COLORS[name]] ?? t.dim ?? t.foreground).slice(0, 7);
}

// A callout's icon over the two cells its `[!kind]` became.
function CalloutIcon({ icon, color, x, cw, rowH }) {
  const side = Math.round(Math.min(rowH * 0.7, cw * 1.9));
  return div()
    .absolute()
    .top(Math.round((rowH - side) / 2))
    .left(x)
    .size(side)
    .text_color(color)
    .child(Icon(icon, side));
}

// A table's cut edge: strips of the background, clearer toward the text.
const FADE = ["e6", "b3", "80", "4d", "1f"];
function Fade({ t, x, side }) {
  const step = 4;
  const bg = t.background.slice(0, 7);
  return FADE.map((alpha, n) =>
    div()
      .absolute()
      .top(0)
      .h_full()
      .w(step)
      .left(side === "right" ? x - (n + 1) * step : x + n * step)
      .bg(`${bg}${alpha}`),
  );
}

// A task's box over the two cells markdown's `[ ]` became: empty, or filled and ticked.
// A locked one takes no clicks.
function TaskBox({ t, id, done, status, x, cw, rowH, accent, locked }) {
  const side = Math.round(Math.min(rowH * 0.6, cw * 1.8));
  // Obsidian's other statuses: `[/]` in progress, `[>]` moved, `[?]` a question, `[-]` cancelled,
  // `[!]` important. They show their sign and take no click (liveTaskAt).
  const mark = status && TASK_SIGNS[status];
  if (mark)
    return div()
      .id(id)
      .absolute()
      .top(Math.round((rowH - side) / 2))
      .left(x + Math.round((cw * 2 - side) / 2))
      .size(side)
      .rounded(4)
      .border_1()
      .border_color(status === "-" ? t.dim : (t[mark.color] ?? accent))
      .text_color(status === "-" ? t.dim : (t[mark.color] ?? accent))
      .flex()
      .items_center()
      .justify_center()
      .child(Icon(mark.icon, Math.round(side * 0.8)));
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
    .when(!locked, (el) => el.cursor_pointer())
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
    // A callout's title takes its colour.
    if (info.callout?.head && kind !== "meta" && kind !== "quote" && (col < 0 || !info.callout.noTitle)) return "callout";
    if (info.quote && kind === "comment") return null;
    return kind;
  });
  // The space after a task's box goes with the box: a done task is struck from its first word.
  const box = kinds.lastIndexOf("task");
  if (box >= 0) for (let i = box + 1; i < kinds.length && layout.shown[i] === " "; i++) kinds[i] = "task";
  return kinds;
}

// A table row's text from..to with its box-drawing cells blank: tableLines draws them.
function tableText(shown, cells, from, to) {
  const out = new Array(to - from);
  for (let i = from; i < to; i++) out[i - from] = (cells[i] === "tpipe" || cells[i] === "trule") && shown[i] !== " " ? " " : shown[i];
  return out.join("");
}

// The lines of a table row: a full-height line through each pipe, and on the header's rule
// row one across, from the first pipe to the last. Only the columns in `seen` get elements,
// placed from seen.from: a wide table's row is thousands of cells, a few dozen show.
function tableLines(shown, cells, from, to, seen, cw, color) {
  const out = [];
  let first = -1;
  let last = -1;
  let rule = false;
  for (let i = from; i < to; i++) {
    if (cells[i] === "trule") rule = true;
    if (cells[i] === "tpipe" && shown[i] !== " ") {
      if (i >= seen.from && i < seen.to) out.push(div().absolute().top(0).h_full().left(Math.round((i - seen.from + 0.5) * cw)).w(1).bg(color));
      if (first < 0) first = i;
      last = i;
    }
  }
  const a = Math.max(first, seen.from - 1);
  const b = Math.min(last, seen.to);
  if (rule && first >= 0 && b > a)
    out.push(div().absolute().left(Math.round((a - seen.from + 0.5) * cw)).w(Math.round((b - a) * cw) + 1).h(1).top_1_2().bg(color));
  return out;
}

// Cells from..to as runs of one colour.
function segments(shown, cells, from, to) {
  // Runs of one kind, each cut from `shown` once.
  const out = [];
  for (let i = from, start = from; i < to; i++)
    if (i + 1 === to || cells[i + 1] !== cells[start]) {
      out.push({ text: shown.slice(start, i + 1), kind: cells[start] });
      start = i + 1;
    }
  return out;
}
