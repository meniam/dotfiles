// core.js: what an edit does, apart from how it's drawn or which key asked for it. One
// selection (anchor and head), an undo history, and the commands keys map to: typing with
// auto-closed brackets, Enter with indentation, Tab and Shift-Tab over lines, moving by
// character, word, line and page, find and replace, and the bracket matching the cursor.
// Nothing here knows Herdr, so tests run it in Node.
import { Doc, colAtVisual, visualCol } from "./doc.js";

const WORD = /[\p{L}\p{N}_$]/u;
const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = { ")": "(", "]": "[", "}": "{" };
const QUOTES = new Set(['"', "'", "`"]);
const MERGE_MS = 1000;
const HISTORY = 1000;
const BRACKET_SCAN = 20000;
const MAX_MATCHES = 20000;

const isWord = (ch) => Boolean(ch) && WORD.test(ch);
const isSpace = (ch) => ch === " " || ch === "\t";
const leading = (text) => /^[ \t]*/.exec(text)[0];

// The file's own indent: tabs if more lines start with one, else the most common step
// between neighbouring indents. `fallback` when the file says nothing.
export function detectIndent(lines, fallback = "  ") {
  let tabs = 0;
  let spaces = 0;
  const steps = new Map();
  let last = 0;
  for (let i = 0; i < Math.min(lines.length, 5000); i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line[0] === "\t") tabs++;
    else if (line[0] === " ") spaces++;
    const width = line[0] === " " ? leading(line).length : 0;
    const step = Math.abs(width - last);
    if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    last = width;
  }
  if (tabs > spaces) return "\t";
  if (!spaces) return fallback;
  let best = 0;
  let count = 0;
  for (const [step, n] of steps) if (n > count) [best, count] = [step, n];
  return best ? " ".repeat(best) : fallback;
}

export class EditorCore {
  // options: tabSize (how wide a tab draws), indent (the unit Tab adds), colonIndent (Enter
  // after `:` indents, for Python and YAML), autoClose.
  constructor(text = "", options = {}) {
    this.doc = new Doc(text);
    this.tabSize = options.tabSize ?? 4;
    this.indentUnit = options.indent ?? detectIndent(this.doc.lines, options.fallbackIndent ?? "  ");
    this.colonIndent = Boolean(options.colonIndent);
    this.autoClose = options.autoClose !== false;
    this.anchor = 0;
    this.head = 0;
    // The column Up and Down keep to across short lines, on screen (tabs expanded).
    this.goal = null;
    this.undoStack = [];
    this.redoStack = [];
    this.ids = 0;
    this.savedId = 0;
    // A saved state or a cursor move ends the run of typing that undoes as one step.
    this.sealed = true;
    this.version = 0;
    // Edits since the syntax layer last looked: { from, to, length } in the old text's terms.
    this.changes = [];
    this.lineCopy = null;
    this.findCache = null;
    // Selections besides the main one ({ anchor, head, goal }), in no order. The main one
    // stays in anchor and head, so a command that knows of one selection still works.
    this.others = [];
    // Folded blocks: { from, to }, the header line's end and the last hidden line's end.
    this.folds = [];
    // Set by the view when wrapped rows decide where Up and Down go (editor/display.js).
    this.display = null;
    this.grouping = false;
    this.occurrenceWord = null;
  }

  // ---- state ----

  get from() {
    return Math.min(this.anchor, this.head);
  }

  get to() {
    return Math.max(this.anchor, this.head);
  }

  get empty() {
    return this.anchor === this.head;
  }

  stateId() {
    return this.undoStack.length ? this.undoStack[this.undoStack.length - 1].id : 0;
  }

  get dirty() {
    return this.stateId() !== this.savedId;
  }

  markSaved() {
    this.savedId = this.stateId();
    this.sealed = true;
  }

  text() {
    return this.doc.text();
  }

  selectedText() {
    return this.doc.slice(this.from, this.to);
  }

  // Replaces everything, as after the file changed on disk: one undoable step when `undoable`.
  reset(text, { undoable = false } = {}) {
    this.others = [];
    this.folds = [];
    if (undoable) {
      const { line, col } = this.doc.lineCol(this.head);
      this.change(0, this.doc.length, text.replace(/\r\n/g, "\n"), null, "other");
      const at = this.doc.posOf(line, col);
      this.anchor = this.head = at;
      this.sealed = true;
      return;
    }
    const { line, col } = this.doc.lineCol(this.head);
    const before = this.doc.length;
    this.doc = new Doc(text);
    this.changes.push({ from: 0, to: before, length: this.doc.length, reset: true });
    this.version++;
    this.undoStack = [];
    this.redoStack = [];
    this.savedId = 0;
    this.sealed = true;
    this.anchor = this.head = this.doc.posOf(line, col);
    this.goal = null;
  }

  // One selection: the others go.
  setSelection(anchor, head = anchor, { keepGoal = false } = {}) {
    this.anchor = this.doc.clamp(anchor);
    this.head = this.doc.clamp(head);
    if (!keepGoal) this.goal = null;
    this.others = [];
    this.sealed = true;
  }

  // ---- several selections ----

  get multi() {
    return this.others.length > 0;
  }

  // Every selection, the main one first: { anchor, head, goal, primary }.
  allRanges() {
    const out = [{ anchor: this.anchor, head: this.head, goal: this.goal, primary: true }];
    for (const r of this.others) out.push({ anchor: r.anchor, head: r.head, goal: r.goal ?? null, primary: false });
    return out;
  }

  // Selections in text order, as { from, to, anchor, head, primary }.
  sortedRanges() {
    return this.allRanges()
      .map((r) => ({ ...r, from: Math.min(r.anchor, r.head), to: Math.max(r.anchor, r.head) }))
      .sort((a, b) => a.from - b.from || a.to - b.to);
  }

  // Puts the selections back from a list: in order, those that overlap or meet as cursors
  // merged into one. The one marked `primary` (else the last) becomes the main one.
  setRanges(list) {
    const doc = this.doc;
    const items = list
      .map((r) => {
        const anchor = doc.clamp(r.anchor);
        const head = doc.clamp(r.head);
        return { anchor, head, goal: r.goal ?? null, primary: Boolean(r.primary), from: Math.min(anchor, head), to: Math.max(anchor, head) };
      })
      .sort((a, b) => a.from - b.from || a.to - b.to);
    const merged = [];
    for (const r of items) {
      const last = merged[merged.length - 1];
      if (last && (r.from < last.to || (r.from === last.to && (r.from === r.to || last.from === last.to)))) {
        const from = Math.min(last.from, r.from);
        const to = Math.max(last.to, r.to);
        const keep = r.primary ? r : last;
        const backward = keep.head < keep.anchor;
        last.from = from;
        last.to = to;
        last.anchor = backward ? to : from;
        last.head = backward ? from : to;
        last.primary = last.primary || r.primary;
        last.goal = keep.goal;
        continue;
      }
      merged.push({ ...r });
    }
    let main = merged.findIndex((r) => r.primary);
    if (main < 0) main = merged.length - 1;
    const primary = merged[main];
    this.anchor = primary.anchor;
    this.head = primary.head;
    this.goal = primary.goal;
    this.others = merged.filter((_, i) => i !== main).map((r) => ({ anchor: r.anchor, head: r.head, goal: r.goal }));
  }

  // Back to the main selection alone (Escape).
  singleSelection() {
    if (!this.others.length) return false;
    this.others = [];
    this.sealed = true;
    return true;
  }

  snapshot() {
    return { anchor: this.anchor, head: this.head, others: this.others.length ? this.others.map((r) => ({ anchor: r.anchor, head: r.head })) : null };
  }

  restore(sel) {
    this.anchor = sel.anchor;
    this.head = sel.head ?? sel.anchor;
    this.others = sel.others ? sel.others.map((r) => ({ anchor: r.anchor, head: r.head, goal: null })) : [];
    this.goal = null;
  }

  // Alt-click: a cursor at `pos` goes if there is one there (unless it's the last), else
  // one is added there and becomes the main one.
  toggleCursor(pos) {
    pos = this.doc.clamp(pos);
    const ranges = this.allRanges();
    const at = ranges.findIndex((r) => r.anchor === r.head && r.head === pos);
    if (at >= 0) {
      if (ranges.length === 1) return;
      ranges.splice(at, 1);
      if (at === 0) ranges[ranges.length - 1].primary = true;
    } else {
      for (const r of ranges) r.primary = false;
      ranges.push({ anchor: pos, head: pos, goal: null, primary: true });
    }
    this.setRanges(ranges);
    this.sealed = true;
  }

  // Cmd-Alt-Up and Down: a cursor on the line above the topmost cursor (or below the
  // lowest) at the same screen column, past folded lines.
  addCursorVertical(dir) {
    const { doc } = this;
    const ranges = this.allRanges();
    let base = ranges[0];
    for (const r of ranges) if (dir < 0 ? r.head < base.head : r.head > base.head) base = r;
    const { line, col } = doc.lineCol(base.head);
    const goal = base.goal ?? visualCol(doc.line(line), col, this.tabSize);
    let next = line + dir;
    while (next >= 0 && next < doc.lineCount && this.isHidden(next)) next += dir;
    if (next < 0 || next >= doc.lineCount) return false;
    const pos = doc.lineStart(next) + colAtVisual(doc.line(next), goal, this.tabSize);
    for (const r of ranges) r.primary = false;
    base.goal = goal;
    ranges.push({ anchor: pos, head: pos, goal, primary: true });
    this.setRanges(ranges);
    this.goal = goal;
    this.sealed = true;
    return true;
  }

  // Alt-Shift-drag: one selection per line from `anchorLine` to `headLine`, each between
  // the same two screen columns. A line too short gets a cursor at its end. `skip(line)`
  // leaves a line out (folded away).
  setColumnSelection(anchorLine, anchorV, headLine, headV, skip = null) {
    const { doc } = this;
    const step = headLine >= anchorLine ? 1 : -1;
    const ranges = [];
    for (let line = anchorLine; ; line += step) {
      if (line >= 0 && line < doc.lineCount && !skip?.(line)) {
        const text = doc.line(line);
        const start = doc.lineStart(line);
        ranges.push({ anchor: start + colAtVisual(text, anchorV, this.tabSize), head: start + colAtVisual(text, headV, this.tabSize), goal: headV, primary: line === headLine });
      }
      if (line === headLine) break;
    }
    if (!ranges.length) return;
    ranges[ranges.length - 1].primary = true;
    this.setRanges(ranges);
    this.sealed = true;
  }

  // Cmd-D: with an empty main cursor, the word under each cursor; then the next match of the
  // main selection after it, wrapping round, as a new main selection. A word picked this way
  // matches whole words only. options: caseSensitive. Answers whether anything changed.
  addNextOccurrence(options = {}) {
    const { doc } = this;
    if (this.empty) {
      const ranges = this.allRanges().map((r) => {
        if (r.anchor !== r.head) return r;
        const w = this.wordAt(r.head);
        return w.to > w.from && isWord(doc.charAt(w.from)) ? { ...r, anchor: w.from, head: w.to } : r;
      });
      this.setRanges(ranges);
      if (this.empty) return false;
      this.occurrenceWord = this.selectedText();
      this.sealed = true;
      return true;
    }
    const needle = this.selectedText();
    const whole = this.occurrenceWord === needle;
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), `gu${options.caseSensitive ? "" : "i"}`);
    const text = this.doc.lines.join("\n");
    const taken = new Set(this.allRanges().map((r) => `${Math.min(r.anchor, r.head)}:${Math.max(r.anchor, r.head)}`));
    const fits = (m) => {
      const from = m.index;
      const to = from + m[0].length;
      if (taken.has(`${from}:${to}`) || to === from) return false;
      return !whole || (!isWord(text[from - 1] ?? "") && !isWord(text[to] ?? ""));
    };
    const search = (start, end) => {
      re.lastIndex = start;
      for (let m; (m = re.exec(text)) && m.index < end; ) {
        if (fits(m)) return m;
        if (m[0].length === 0) re.lastIndex++;
      }
      return null;
    };
    const m = search(this.to, text.length) ?? search(0, this.from);
    if (!m) return false;
    const ranges = this.allRanges();
    for (const r of ranges) r.primary = false;
    ranges.push({ anchor: m.index, head: m.index + m[0].length, goal: null, primary: true });
    this.setRanges(ranges);
    this.sealed = true;
    return true;
  }

  // Runs a one-selection command `fn(range)` once per selection, last in the text first, as
  // one undoable step. Each run's edits move the selections not yet run and those done.
  eachRange(fn) {
    const ranges = this.allRanges().sort((a, b) => Math.min(b.anchor, b.head) - Math.min(a.anchor, a.head));
    ranges.forEach((r, i) => (r.order = ranges.length - 1 - i));
    // Selections already run sit above the edits still to come: they share one shift,
    // `shift`, kept apart (their own values are less it) rather than added to each, so a
    // column of ten thousand cursors costs ten thousand steps, not their square. Only those
    // an edit reaches into are moved one by one.
    let shift = 0;
    const group = this.beginGroup();
    try {
      for (let i = 0; i < ranges.length; i++) {
        const r = ranges[i];
        this.anchor = r.anchor;
        this.head = r.head;
        this.goal = r.goal;
        this.others = [];
        this.sealed = true;
        const start = this.changes.length;
        fn(r);
        // This one's own edits don't move it: it is put where the shift will be after them.
        let own = 0;
        for (let k = start; k < this.changes.length; k++) own += this.changes[k].length - (this.changes[k].to - this.changes[k].from);
        r.anchor = this.anchor - shift - own;
        r.head = this.head - shift - own;
        r.goal = this.goal;
        for (let k = start; k < this.changes.length; k++) {
          const c = this.changes[k];
          const delta = c.length - (c.to - c.from);
          // Those run, lowest first, until one lies wholly past the edit.
          for (let j = i - 1; j >= 0; j--) {
            const o = ranges[j];
            if (Math.min(o.anchor, o.head) + shift > c.to) break;
            o.anchor = mapPos(o.anchor + shift, c, true) - shift - delta;
            o.head = mapPos(o.head + shift, c, true) - shift - delta;
          }
          // Those yet to run, highest first, while the edit reaches down to them.
          for (let j = i + 1; j < ranges.length; j++) {
            const o = ranges[j];
            if (Math.max(o.anchor, o.head) < c.from) break;
            o.anchor = mapPos(o.anchor, c, false);
            o.head = mapPos(o.head, c, false);
          }
          shift += delta;
        }
      }
      for (const r of ranges) {
        r.anchor += shift;
        r.head += shift;
      }
    } finally {
      this.endGroup(group, ranges);
    }
  }

  // Edits made between these two calls undo as one step. `ranges` are the selections after.
  beginGroup() {
    const group = { mark: this.undoStack.length, before: this.snapshot(), sealed: this.sealed, count: this.others.length + 1 };
    this.grouping = true;
    return group;
  }

  endGroup(group, ranges = null) {
    this.grouping = false;
    if (ranges) this.setRanges(ranges);
    const steps = this.undoStack.splice(group.mark);
    if (!steps.length) {
      this.sealed = true;
      return;
    }
    const kinds = new Set(steps.map((s) => s.kind));
    const kind = kinds.size === 1 ? steps[0].kind : "other";
    const parts = steps.flatMap((s) => s.parts ?? [{ from: s.from, removed: s.removed, inserted: s.inserted }]);
    const after = this.snapshot();
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (top?.parts && !group.sealed && kind !== "other" && top.kind === kind && top.count === group.count && now - top.at < MERGE_MS) {
      top.parts.push(...parts);
      top.after = after;
      top.at = now;
    } else {
      this.undoStack.push({ id: ++this.ids, parts, before: group.before, after, kind, at: now, count: group.count });
      if (this.undoStack.length > HISTORY) this.undoStack.shift();
    }
    this.redoStack = [];
    this.sealed = false;
  }

  // Several edits, given in the text as it is now and not overlapping, as one undoable
  // step: [{ from, to, text, assoc }]. A selection at an edit's place stays before an insert
  // with `assoc` -1 and goes after it otherwise.
  applyEdits(edits, kind = "other") {
    if (!edits.length) return;
    // Edits last first; selections highest first. Those wholly past an edit share one
    // shift (see eachRange), the rest move one by one.
    const ranges = this.allRanges().sort((a, b) => Math.min(b.anchor, b.head) - Math.min(a.anchor, a.head));
    let shift = 0;
    let above = 0;
    const group = this.beginGroup();
    try {
      for (const e of [...edits].sort((a, b) => b.from - a.from)) {
        const c = { from: e.from, to: e.to, length: e.text.length };
        while (above < ranges.length && Math.min(ranges[above].anchor, ranges[above].head) > c.to) {
          ranges[above].anchor -= shift;
          ranges[above].head -= shift;
          above++;
        }
        this.change(e.from, e.to, e.text, null, kind);
        for (let j = above; j < ranges.length; j++) {
          const r = ranges[j];
          if (Math.max(r.anchor, r.head) < c.from) break;
          r.anchor = mapPos(r.anchor, c, e.assoc !== -1);
          r.head = mapPos(r.head, c, e.assoc !== -1);
        }
        shift += c.length - (c.to - c.from);
      }
      for (let j = 0; j < above; j++) {
        ranges[j].anchor += shift;
        ranges[j].head += shift;
      }
    } finally {
      this.endGroup(group, ranges);
    }
  }

  // ---- folds ----

  // The fold whose header is `line`, or null.
  foldAt(line) {
    const { doc } = this;
    return this.folds.find((f) => doc.lineAt(f.from) === line) ?? null;
  }

  isHidden(line) {
    if (!this.folds.length) return false;
    const { doc } = this;
    return this.folds.some((f) => line > doc.lineAt(f.from) && line <= doc.lineAt(f.to));
  }

  // Hides lines header+1..last.
  fold(header, last) {
    const { doc } = this;
    if (last <= header || header < 0 || last >= doc.lineCount) return false;
    const from = doc.lineEnd(header);
    if (this.folds.some((f) => f.from === from)) return false;
    this.folds.push({ from, to: doc.lineEnd(last) });
    this.folds.sort((a, b) => a.from - b.from);
    // A cursor folded away goes to the header's end.
    const ranges = this.allRanges();
    let moved = false;
    for (const r of ranges)
      for (const key of ["anchor", "head"])
        if (r[key] > from && r[key] <= doc.lineEnd(last)) {
          r[key] = from;
          moved = true;
        }
    if (moved) this.setRanges(ranges);
    return true;
  }

  unfold(header) {
    const before = this.folds.length;
    const { doc } = this;
    this.folds = this.folds.filter((f) => doc.lineAt(f.from) !== header);
    return this.folds.length !== before;
  }

  // Unfolds whatever hides a cursor or a selection's end. Answers whether anything opened.
  revealFolds() {
    if (!this.folds.length) return false;
    const before = this.folds.length;
    const ends = [];
    for (const r of this.allRanges()) ends.push(r.anchor, r.head);
    this.folds = this.folds.filter((f) => !ends.some((p) => p > f.from && p <= f.to));
    return this.folds.length !== before;
  }

  // Folds follow an edit; one the edit reaches into opens.
  mapFolds(from, to, length) {
    if (!this.folds.length) return;
    const delta = length - (to - from);
    const out = [];
    for (const f of this.folds) {
      if (to <= f.from) out.push({ from: f.from + delta, to: f.to + delta });
      else if (from > f.to) out.push(f);
    }
    this.folds = out;
  }

  // ---- the one way text changes ----

  replaceDoc(from, to, text) {
    const removed = this.doc.replace(from, to, text);
    this.version++;
    this.changes.push({ from, to, length: text.length });
    this.mapFolds(from, to, text.length);
    return removed;
  }

  // Replaces [from, to) with `text` and puts the selection at `sel` (default: after the
  // insert). `kind` "type" and "delete" join the previous step when they continue it.
  change(from, to, text, sel = null, kind = "other") {
    const before = this.snapshot();
    const removed = this.replaceDoc(from, to, text);
    // Other selections, when a command acted on the main one alone, follow the edit.
    if (this.others.length && !this.grouping) {
      const c = { from, to, length: text.length };
      for (const r of this.others) {
        r.anchor = mapPos(r.anchor, c, true);
        r.head = mapPos(r.head, c, true);
      }
    }
    const after = sel ?? { anchor: from + text.length, head: from + text.length };
    this.anchor = after.anchor;
    this.head = after.head ?? after.anchor;
    this.goal = null;
    this.redoStack = [];
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && !top.parts && !this.sealed && kind !== "other" && top.kind === kind && now - top.at < MERGE_MS && this.joins(top, from, to, text, removed)) {
      top.at = now;
      top.after = this.snapshot();
      return removed;
    }
    this.undoStack.push({ id: ++this.ids, from, removed, inserted: text, before, after: this.snapshot(), kind, at: now });
    if (this.undoStack.length > HISTORY && !this.grouping) this.undoStack.shift();
    this.sealed = false;
    return removed;
  }

  joins(top, from, to, text, removed) {
    if (top.kind === "type" && from === to && from === top.from + top.inserted.length) {
      top.inserted += text;
      return true;
    }
    if (top.kind === "delete" && !text && !top.inserted) {
      if (to === top.from) {
        top.from = from;
        top.removed = removed + top.removed;
        return true;
      }
      if (from === top.from) {
        top.removed += removed;
        return true;
      }
    }
    return false;
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return false;
    // A step over several selections is its edits in order: undone last first.
    const parts = step.parts ?? [step];
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      this.replaceDoc(p.from, p.from + p.inserted.length, p.removed);
    }
    this.redoStack.push(step);
    this.restore(step.before);
    this.sealed = true;
    return true;
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return false;
    for (const p of step.parts ?? [step]) this.replaceDoc(p.from, p.from + p.removed.length, p.inserted);
    this.undoStack.push(step);
    this.restore(step.after);
    this.sealed = true;
    return true;
  }

  takeChanges() {
    const changes = this.changes;
    this.changes = [];
    return changes;
  }

  // ---- typing ----

  // One typed character (or an IME string). Brackets and quotes close themselves, a closer
  // typed before the same closer steps over it, and a closer typed first on a line takes
  // one indent back.
  type(text) {
    if (this.others.length) return this.eachRange(() => this.type(text));
    const { doc } = this;
    const from = this.from;
    const to = this.to;
    if (text.length !== 1) return this.change(from, to, text, null, "type");
    const ch = text;
    const next = doc.charAt(to);
    const prev = doc.charAt(from - 1);
    const pair = OPENERS[ch] ?? (QUOTES.has(ch) ? ch : null);
    if (this.autoClose && pair && from !== to) {
      const inner = doc.slice(from, to);
      return this.change(from, to, ch + inner + pair, { anchor: from + 1, head: to + 1 }, "other");
    }
    if (this.autoClose && from === to && (CLOSERS[ch] || QUOTES.has(ch)) && next === ch) {
      this.anchor = this.head = to + 1;
      this.goal = null;
      return;
    }
    // An opener closes itself before nothing, a blank, a closer, punctuation or a line's end.
    if (this.autoClose && from === to && OPENERS[ch] && (!next || next === "\n" || isSpace(next) || CLOSERS[next] || ",;:".includes(next))) {
      return this.change(from, to, ch + OPENERS[ch], { anchor: from + 1 }, "type");
    }
    if (this.autoClose && from === to && QUOTES.has(ch) && !isWord(prev) && prev !== ch && (!next || next === "\n" || isSpace(next) || CLOSERS[next] || ",;:".includes(next))) {
      return this.change(from, to, ch + ch, { anchor: from + 1 }, "type");
    }
    if (CLOSERS[ch] && from === to) {
      const line = doc.lineAt(from);
      const start = doc.lineStart(line);
      const before = doc.slice(start, from);
      if (before && !before.trim()) {
        const indent = this.outdented(before);
        return this.change(start, to, indent + ch, null, "type");
      }
    }
    return this.change(from, to, ch, null, "type");
  }

  // `indent` with one unit taken off, counting a tab as tabSize columns.
  outdented(indent) {
    const width = visualCol(indent, indent.length, this.tabSize);
    const unit = this.indentUnit === "\t" ? this.tabSize : this.indentUnit.length;
    const target = Math.max(0, Math.ceil(width / unit) * unit - unit);
    return this.indentUnit === "\t" ? "\t".repeat(target / this.tabSize) : " ".repeat(target);
  }

  // Enter: the line's indent, one more after an opener (or `:` where that opens a block), and
  // between a pair the closer goes on a line of its own.
  newline() {
    if (this.others.length) return this.eachRange(() => this.newline());
    const { doc } = this;
    const from = this.from;
    let to = this.to;
    const line = doc.lineAt(from);
    const start = doc.lineStart(line);
    const before = doc.slice(start, from);
    const indent = leading(before);
    const after = doc.slice(to, doc.lineEnd(doc.lineAt(to)));
    // Blanks after the cursor would start the new line; they go.
    to += leading(after).length;
    const last = before.trimEnd().slice(-1);
    const next = doc.charAt(to);
    const opens = Boolean(OPENERS[last]) || (this.colonIndent && last === ":");
    if (opens && OPENERS[last] && next === OPENERS[last]) {
      const inner = "\n" + indent + this.indentUnit;
      return this.change(from, to, inner + "\n" + indent, { anchor: from + inner.length }, "other");
    }
    // A line of only blanks keeps its indent for the next one and loses it itself.
    const trimFrom = before.trim() ? from - (before.length - before.trimEnd().length) : start;
    const text = "\n" + indent + (opens ? this.indentUnit : "");
    return this.change(trimFrom, to, text, null, "other");
  }

  // ---- deleting ----

  backspace({ word = false, line = false } = {}) {
    if (this.others.length) return this.eachRange(() => this.backspace({ word, line }));
    const { doc } = this;
    if (!this.empty) return this.change(this.from, this.to, "", null, "delete");
    const at = this.head;
    if (at === 0) return;
    const { line: index, col } = doc.lineCol(at);
    const start = doc.lineStart(index);
    let from = at - 1;
    if (line) from = col === 0 ? at - 1 : start;
    else if (word) from = this.wordLeft(at);
    else {
      const before = doc.slice(start, at);
      const prev = doc.charAt(at - 1);
      const next = doc.charAt(at);
      if (this.autoClose && ((OPENERS[prev] && OPENERS[prev] === next) || (QUOTES.has(prev) && prev === next)))
        return this.change(at - 1, at + 1, "", null, "delete");
      if (col > 0 && before.length && !before.trim() && this.indentUnit !== "\t" && !before.includes("\t")) {
        const unit = this.indentUnit.length;
        from = at - (((col - 1) % unit) + 1);
      } else if (isLowSurrogate(doc.charAt(at - 1)) && at >= 2) from = at - 2;
    }
    return this.change(from, at, "", null, "delete");
  }

  deleteForward({ word = false } = {}) {
    if (this.others.length) return this.eachRange(() => this.deleteForward({ word }));
    const { doc } = this;
    if (!this.empty) return this.change(this.from, this.to, "", null, "delete");
    const at = this.head;
    if (at >= doc.length) return;
    let to = word ? this.wordRight(at) : at + 1;
    if (!word && isHighSurrogate(doc.charAt(at))) to = at + 2;
    return this.change(at, to, "", { anchor: at }, "delete");
  }

  // ---- moving ----

  wordLeft(pos) {
    const { doc } = this;
    let p = pos;
    while (p > 0 && isSpace(doc.charAt(p - 1))) p--;
    if (p > 0 && doc.charAt(p - 1) === "\n") return p - 1;
    if (p > 0 && isWord(doc.charAt(p - 1))) while (p > 0 && isWord(doc.charAt(p - 1))) p--;
    else while (p > 0 && !isWord(doc.charAt(p - 1)) && !isSpace(doc.charAt(p - 1)) && doc.charAt(p - 1) !== "\n") p--;
    return p;
  }

  wordRight(pos) {
    const { doc } = this;
    const end = doc.length;
    let p = pos;
    while (p < end && isSpace(doc.charAt(p))) p++;
    if (p < end && doc.charAt(p) === "\n") return p === pos ? p + 1 : p;
    if (p < end && isWord(doc.charAt(p))) while (p < end && isWord(doc.charAt(p))) p++;
    else while (p < end && !isWord(doc.charAt(p)) && !isSpace(doc.charAt(p)) && doc.charAt(p) !== "\n") p++;
    return p;
  }

  // `how`: left, right, wordLeft, wordRight, up, down, lineStart, lineEnd, docStart, docEnd,
  // pageUp, pageDown. `select` extends the selection instead of moving the cursor.
  move(how, { select = false, page = 20 } = {}) {
    if (this.others.length) return this.eachRange(() => this.move(how, { select, page }));
    const { doc } = this;
    const head = this.head;
    if (!select && !this.empty && (how === "left" || how === "right")) {
      const at = how === "left" ? this.from : this.to;
      return this.setSelection(at);
    }
    let target = head;
    let keepGoal = false;
    switch (how) {
      case "left":
        target = head - (isLowSurrogate(doc.charAt(head - 1)) ? 2 : 1);
        break;
      case "right":
        target = head + (isHighSurrogate(doc.charAt(head)) ? 2 : 1);
        break;
      case "wordLeft":
        target = this.wordLeft(head);
        break;
      case "wordRight":
        target = this.wordRight(head);
        break;
      case "up":
      case "down":
      case "pageUp":
      case "pageDown": {
        const step = { up: -1, down: 1, pageUp: -page, pageDown: page }[how];
        target = this.vertical(head, step);
        keepGoal = true;
        break;
      }
      case "lineStart": {
        // Home toggles between the first non-blank and the very start.
        const line = doc.lineAt(head);
        const start = doc.lineStart(line);
        const first = start + leading(doc.line(line)).length;
        target = head === first ? start : first;
        break;
      }
      case "lineEnd":
        target = doc.lineEnd(doc.lineAt(head));
        break;
      case "docStart":
        target = 0;
        break;
      case "docEnd":
        target = doc.length;
        break;
    }
    target = doc.clamp(target);
    this.setSelection(select ? this.anchor : target, target, { keepGoal });
  }

  vertical(pos, step) {
    // Wrapped rows: the view's line map knows the rows (editor/display.js).
    if (this.display) {
      const r = this.display.vertical(pos, step, this.goal);
      this.goal = r.goal;
      return r.pos;
    }
    const { doc } = this;
    const { line, col } = doc.lineCol(pos);
    if (this.goal === null) this.goal = visualCol(doc.line(line), col, this.tabSize);
    let next = line + step;
    // Folded lines don't count as lines to step over.
    if (this.folds.length) {
      const dir = Math.sign(step);
      next = line;
      for (let n = Math.abs(step); n > 0; n--) {
        next += dir;
        while (next >= 0 && next < doc.lineCount && this.isHidden(next)) next += dir;
      }
    }
    if (next < 0) return 0;
    if (next >= doc.lineCount) return doc.length;
    return doc.lineStart(next) + colAtVisual(doc.line(next), this.goal, this.tabSize);
  }

  wordAt(pos) {
    const { doc } = this;
    let from = pos;
    let to = pos;
    const test = isWord(doc.charAt(pos)) || !isWord(doc.charAt(pos - 1)) ? isWord : null;
    const word = test ?? isWord;
    if (!word(doc.charAt(pos)) && !word(doc.charAt(pos - 1))) {
      // Not in a word: a run of the same kind of character, like a double-click does.
      const ch = doc.charAt(pos);
      if (!ch || ch === "\n") return { from: pos, to: pos };
      const same = isSpace(ch) ? isSpace : (c) => c === ch;
      while (from > 0 && same(doc.charAt(from - 1))) from--;
      while (to < doc.length && same(doc.charAt(to))) to++;
      return { from, to };
    }
    while (from > 0 && word(doc.charAt(from - 1))) from--;
    while (to < doc.length && word(doc.charAt(to))) to++;
    return { from, to };
  }

  selectWord(pos) {
    const { from, to } = this.wordAt(pos);
    this.setSelection(from, to);
  }

  selectLine(line) {
    const { doc } = this;
    const start = doc.lineStart(line);
    const end = line + 1 < doc.lineCount ? doc.lineStart(line + 1) : doc.length;
    this.setSelection(start, end);
  }

  selectAll() {
    this.setSelection(0, this.doc.length);
  }

  // The lines each selection's command over lines acts on, as runs { first, last } in order,
  // runs that touch or overlap merged.
  lineGroups() {
    const { doc } = this;
    const groups = [];
    for (const r of this.sortedRanges()) {
      const first = doc.lineAt(r.from);
      let last = doc.lineAt(r.to);
      if (last > first && r.to === doc.lineStart(last)) last--;
      const prev = groups[groups.length - 1];
      if (prev && first <= prev.last + 1) prev.last = Math.max(prev.last, last);
      else groups.push({ first, last });
    }
    return groups;
  }

  // ---- lines ----

  // The lines a command over lines acts on: those the selection touches, without the last
  // when the selection ends at its very start.
  selectedLines() {
    const { doc } = this;
    const first = doc.lineAt(this.from);
    let last = doc.lineAt(this.to);
    if (last > first && this.to === doc.lineStart(last)) last--;
    return { first, last };
  }

  // Rewrites lines first..last through `edit(text, index)` as one step, keeping the cursor
  // and anchor on their own lines.
  editLines(first, last, edit, kind = "other") {
    const { doc } = this;
    const from = doc.lineStart(first);
    const to = doc.lineEnd(last);
    const old = [];
    const fresh = [];
    for (let i = first; i <= last; i++) {
      old.push(doc.line(i));
      fresh.push(edit(doc.line(i), i));
    }
    const place = (pos) => {
      const { line, col } = doc.lineCol(pos);
      if (line < first || line > last) return { line, col, outside: true };
      const k = line - first;
      const delta = fresh[k].length - old[k].length;
      const oldIndent = leading(old[k]).length;
      const newIndent = leading(fresh[k]).length;
      return { line, col: col >= oldIndent ? Math.max(newIndent, col + delta) : Math.min(col, newIndent) };
    };
    const ranges = this.allRanges().map((r) => ({ ...r, a: place(r.anchor), h: place(r.head) }));
    const removed = doc.slice(from, to);
    const text = fresh.join("\n");
    if (text === removed) return;
    const grouping = this.grouping;
    this.grouping = true;
    this.change(from, to, text, { anchor: from, head: from }, kind);
    this.grouping = grouping;
    const back = (p) => doc.posOf(p.line, p.col);
    this.setRanges(ranges.map((r) => ({ anchor: back(r.a), head: back(r.h), goal: null, primary: r.primary })));
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.after = this.snapshot();
  }

  // editLines over every selection's lines at once: `edit` sees only the lines they touch.
  editSelectedLines(edit, kind = "other") {
    const groups = this.lineGroups();
    const touched = new Set();
    for (const g of groups) for (let i = g.first; i <= g.last; i++) touched.add(i);
    this.editLines(groups[0].first, groups[groups.length - 1].last, (text, i) => (touched.has(i) ? edit(text, i) : text), kind);
  }

  // Tab: with a selection over lines, indents them; else inserts an indent at the cursor.
  indent() {
    const { doc } = this;
    if (this.others.length) {
      const inline = this.allRanges().every((r) => doc.lineAt(r.anchor) === doc.lineAt(r.head) && !(Math.min(r.anchor, r.head) === doc.lineStart(doc.lineAt(r.head)) && Math.max(r.anchor, r.head) === doc.lineEnd(doc.lineAt(r.head)) && r.anchor !== r.head));
      if (inline) return this.eachRange(() => this.indent());
      return this.editSelectedLines((text) => (text.trim() ? this.indentUnit + text : text));
    }
    if (this.empty || doc.lineAt(this.from) === doc.lineAt(this.to) && !this.coversLine()) {
      if (this.indentUnit === "\t") return this.change(this.from, this.to, "\t", null, "type");
      const { line, col } = doc.lineCol(this.from);
      const v = visualCol(doc.line(line), col, this.tabSize);
      const unit = this.indentUnit.length;
      return this.change(this.from, this.to, " ".repeat(unit - (v % unit)), null, "type");
    }
    const { first, last } = this.selectedLines();
    this.editLines(first, last, (text) => (text.trim() ? this.indentUnit + text : text));
  }

  coversLine() {
    const { doc } = this;
    const line = doc.lineAt(this.from);
    return this.from === doc.lineStart(line) && this.to === doc.lineEnd(line) && this.to > this.from;
  }

  outdent() {
    if (this.others.length)
      return this.editSelectedLines((text) => {
        const indent = leading(text);
        return indent ? this.outdented(indent) + text.slice(indent.length) : text;
      });
    const { first, last } = this.selectedLines();
    this.editLines(first, last, (text) => {
      const indent = leading(text);
      return indent ? this.outdented(indent) + text.slice(indent.length) : text;
    });
  }

  // Alt-Up and Alt-Down: the selected lines swap with the line above or below.
  moveLines(dir) {
    // With several selections, the line runs move one by one, the far end first, so a run
    // never swaps with one that has yet to move.
    if (this.others.length) {
      const groups = this.lineGroups();
      if ((dir < 0 && groups[0].first === 0) || (dir > 0 && groups[groups.length - 1].last >= this.doc.lineCount - 1)) return;
      // Selections are line and column, worked out once: a line in a run moves by one, the
      // line it swaps with by the run's length.
      const ranges = this.allRanges();
      const spots = ranges.map((r) => [this.doc.lineCol(r.anchor), this.doc.lineCol(r.head)]);
      const lineAfter = (line) => {
        let lo = 0;
        let hi = groups.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (groups[mid].first <= line) lo = mid;
          else hi = mid - 1;
        }
        for (const g of [groups[lo], groups[lo + 1]]) {
          if (!g) continue;
          if (line >= g.first && line <= g.last) return line + dir;
          if (line === (dir < 0 ? g.first - 1 : g.last + 1)) return line - dir * (g.last - g.first + 1);
        }
        return line;
      };
      const group = this.beginGroup();
      try {
        for (const g of [...groups].reverse()) {
          const lines = [];
          for (let i = g.first; i <= g.last; i++) lines.push(this.doc.line(i));
          const from = this.doc.lineStart(dir < 0 ? g.first - 1 : g.first);
          const to = this.doc.lineEnd(dir < 0 ? g.last : g.last + 1);
          const moved = dir < 0 ? [...lines, this.doc.line(g.first - 1)] : [this.doc.line(g.last + 1), ...lines];
          this.change(from, to, moved.join("\n"), { anchor: from }, "other");
        }
        ranges.forEach((r, k) => {
          const [a, h] = spots[k];
          r.anchor = this.doc.posOf(lineAfter(a.line), a.col);
          r.head = this.doc.posOf(lineAfter(h.line), h.col);
        });
      } finally {
        this.endGroup(group, ranges);
      }
      return;
    }
    const { doc } = this;
    const { first, last } = this.selectedLines();
    if ((dir < 0 && first === 0) || (dir > 0 && last >= doc.lineCount - 1)) return;
    const lines = [];
    for (let i = first; i <= last; i++) lines.push(doc.line(i));
    const anchor = doc.lineCol(this.anchor);
    const head = doc.lineCol(this.head);
    if (dir < 0) {
      const above = doc.line(first - 1);
      const from = doc.lineStart(first - 1);
      const to = doc.lineEnd(last);
      this.change(from, to, [...lines, above].join("\n"), { anchor: from }, "other");
    } else {
      const below = doc.line(last + 1);
      const from = doc.lineStart(first);
      const to = doc.lineEnd(last + 1);
      this.change(from, to, [below, ...lines].join("\n"), { anchor: from }, "other");
    }
    this.anchor = doc.posOf(anchor.line + dir, anchor.col);
    this.head = doc.posOf(head.line + dir, head.col);
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.after = { anchor: this.anchor, head: this.head };
  }

  duplicateLines() {
    if (this.others.length) {
      // Each run of lines once, the copy below it; the selections stay on the originals.
      const edits = this.lineGroups().map((g) => {
        const lines = [];
        for (let i = g.first; i <= g.last; i++) lines.push(this.doc.line(i));
        const end = this.doc.lineEnd(g.last);
        return { from: end, to: end, text: "\n" + lines.join("\n"), assoc: -1 };
      });
      return this.applyEdits(edits);
    }
    const { doc } = this;
    const { first, last } = this.selectedLines();
    const lines = [];
    for (let i = first; i <= last; i++) lines.push(doc.line(i));
    const end = doc.lineEnd(last);
    const shift = lines.join("\n").length + 1;
    const anchor = this.anchor + shift;
    const head = this.head + shift;
    this.change(end, end, "\n" + lines.join("\n"), { anchor, head }, "other");
  }

  // ---- clipboard ----

  // With nothing selected, Copy and Cut take the whole line, and Paste puts such a line
  // above the cursor's, the way VS Code does.
  copyText() {
    if (this.others.length) {
      // Several selections: their texts a line each. All empty: each cursor's line once.
      const ranges = this.sortedRanges();
      if (ranges.some((r) => r.to > r.from)) {
        this.lineCopy = null;
        return ranges.filter((r) => r.to > r.from).map((r) => this.doc.slice(r.from, r.to)).join("\n");
      }
      const lines = [...new Set(ranges.map((r) => this.doc.lineAt(r.head)))];
      this.lineCopy = lines.map((i) => this.doc.line(i) + "\n").join("");
      return this.lineCopy;
    }
    if (!this.empty) return this.selectedText();
    const line = this.doc.lineAt(this.head);
    this.lineCopy = this.doc.line(line) + "\n";
    return this.lineCopy;
  }

  cut() {
    if (this.others.length) {
      const text = this.copyText();
      const ranges = this.sortedRanges();
      if (ranges.some((r) => r.to > r.from)) this.eachRange(() => !this.empty && this.change(this.from, this.to, "", null, "other"));
      else {
        // One cursor a line: two on a line would cut two lines.
        const seen = new Set();
        this.setRanges(ranges.filter((r) => !seen.has(this.doc.lineAt(r.head)) && seen.add(this.doc.lineAt(r.head))));
        if (this.others.length) this.eachRange(() => this.cut());
        else this.cut();
        this.lineCopy = text;
      }
      return text;
    }
    const text = this.copyText();
    if (!this.empty) {
      this.change(this.from, this.to, "", null, "other");
      return text;
    }
    const { doc } = this;
    const line = doc.lineAt(this.head);
    const col = this.head - doc.lineStart(line);
    const last = line === doc.lineCount - 1;
    // The last line takes the break before it; any other line the break after it.
    const from = last && line > 0 ? doc.lineEnd(line - 1) : doc.lineStart(line);
    const to = last ? doc.length : doc.lineStart(line + 1);
    this.change(from, to, "", { anchor: from }, "other");
    const now = Math.min(line, doc.lineCount - 1);
    this.anchor = this.head = doc.posOf(now, col);
    return text;
  }

  paste(text) {
    const clean = text.replace(/\r\n?/g, "\n");
    if (this.others.length) {
      // As many lines as selections: a line each, in order, the way VS Code spreads them.
      const pieces = clean.replace(/\n$/, "").split("\n");
      const count = this.others.length + 1;
      if (pieces.length === count) return this.eachRange((r) => this.change(this.from, this.to, pieces[r.order], null, "other"));
      return this.eachRange(() => this.paste(clean));
    }
    if (this.empty && this.lineCopy && clean === this.lineCopy) {
      const { doc } = this;
      const start = doc.lineStart(doc.lineAt(this.head));
      return this.change(start, start, clean, { anchor: this.head + clean.length }, "other");
    }
    this.change(this.from, this.to, clean, null, "other");
  }

  // ---- comments ----

  // Cmd-/: each selection's lines become comments, or stop being ones when every line with
  // text already is. `styleOf(line)` says how that line's language comments: { line: "//" }
  // or { block: ["/*", "*/"] }, or null for none. A run takes its first line's style. Line
  // comments go at the run's smallest indent; a block wraps the run's text.
  toggleComment(styleOf) {
    const { doc } = this;
    const edits = [];
    for (const g of this.lineGroups()) {
      const lines = [];
      for (let i = g.first; i <= g.last; i++) lines.push(i);
      const filled = lines.filter((i) => doc.line(i).trim());
      const style = styleOf(filled[0] ?? g.first);
      if (!style) continue;
      if (style.line) {
        const token = style.line;
        const body = filled.length ? filled : lines;
        const commented = filled.length > 0 && filled.every((i) => doc.line(i).slice(leading(doc.line(i)).length).startsWith(token));
        if (commented) {
          for (const i of filled) {
            const text = doc.line(i);
            const at = leading(text).length;
            const n = token.length + (text[at + token.length] === " " ? 1 : 0);
            edits.push({ from: doc.lineStart(i) + at, to: doc.lineStart(i) + at + n, text: "", assoc: 1 });
          }
        } else {
          // The smallest indent, as text: lines indented with tabs and with spaces both keep theirs.
          let indent = null;
          for (const i of body) {
            const lead = leading(doc.line(i));
            if (indent === null || lead.length < indent.length) indent = lead;
          }
          for (const i of body) edits.push({ from: doc.lineStart(i) + Math.min(indent.length, leading(doc.line(i)).length), to: doc.lineStart(i) + Math.min(indent.length, leading(doc.line(i)).length), text: token + " ", assoc: 1 });
        }
        continue;
      }
      const [open, close] = style.block;
      const top = filled[0] ?? g.first;
      const bottom = filled[filled.length - 1] ?? g.last;
      const topText = doc.line(top);
      const bottomText = doc.line(bottom);
      const at = leading(topText).length;
      const end = bottomText.trimEnd().length;
      const opened = topText.slice(at).startsWith(open);
      const closed = bottomText.slice(0, end).endsWith(close) && (top !== bottom || end - at >= open.length + close.length);
      if (opened && closed) {
        const n = open.length + (topText[at + open.length] === " " ? 1 : 0);
        const m = close.length + (bottomText[end - close.length - 1] === " " && (top !== bottom || end - close.length - 1 >= at + n) ? 1 : 0);
        edits.push({ from: doc.lineStart(bottom) + end - m, to: doc.lineStart(bottom) + end, text: "", assoc: 1 });
        edits.push({ from: doc.lineStart(top) + at, to: doc.lineStart(top) + at + n, text: "", assoc: 1 });
      } else {
        edits.push({ from: doc.lineStart(bottom) + end, to: doc.lineStart(bottom) + end, text: " " + close, assoc: -1 });
        edits.push({ from: doc.lineStart(top) + at, to: doc.lineStart(top) + at, text: open + " ", assoc: 1 });
      }
    }
    this.applyEdits(edits.filter((e) => e.to > e.from || e.text));
  }

  // ---- find ----

  // Every match of `query`, cached per text version. options: caseSensitive, regex, wholeWord.
  // Answers { matches, error }.
  findAll(query, options = {}) {
    const key = `${this.version}\0${query}\0${Boolean(options.caseSensitive)}${Boolean(options.regex)}${Boolean(options.wholeWord)}`;
    if (this.findCache?.key === key) return this.findCache.result;
    let result;
    if (!query) result = { matches: [], error: null };
    else {
      try {
        const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const bounded = options.wholeWord ? `(?<![\\p{L}\\p{N}_$])(?:${source})(?![\\p{L}\\p{N}_$])` : source;
        const re = new RegExp(bounded, `gmu${options.caseSensitive ? "" : "i"}`);
        const text = this.doc.lines.join("\n");
        const matches = [];
        let m;
        while ((m = re.exec(text)) && matches.length < MAX_MATCHES) {
          // An empty match (`^`, a lookahead) counts too: Replace inserts there. The search
          // then steps past it by a whole character: one UTF-16 unit lands inside an emoji,
          // where the `u` regex finds the same match again, for ever.
          matches.push({ from: m.index, to: m.index + m[0].length });
          if (m[0].length === 0) re.lastIndex = m.index + (text.codePointAt(m.index) > 0xffff ? 2 : 1);
        }
        result = { matches, error: null, re };
      } catch (e) {
        result = { matches: [], error: String(e?.message ?? e) };
      }
    }
    this.findCache = { key, result };
    return result;
  }

  // Selects the next match after the selection (or before it, `backward`), wrapping round.
  // Answers the match's index, or -1.
  findNext(query, options = {}, backward = false) {
    const { matches } = this.findAll(query, options);
    if (!matches.length) return -1;
    let index;
    if (backward) {
      index = matches.length - 1;
      for (let i = matches.length - 1; i >= 0; i--)
        if (matches[i].to <= this.from && !(matches[i].from === this.from && matches[i].to === this.to)) {
          index = i;
          break;
        }
    } else {
      index = matches.findIndex((m) => m.from >= this.to && !(m.from === this.from && m.to === this.to));
      if (index < 0) index = matches.findIndex((m) => m.from > this.from);
      if (index < 0) index = 0;
    }
    this.setSelection(matches[index].from, matches[index].to);
    return index;
  }

  // The replacement for one match: with a regex, `$1` and friends refer to its groups. The
  // regex runs on the whole text at the match's place (sticky), not on the match cut out:
  // a lookahead, a lookbehind or `^` needs what's around it.
  replacementFor(match, query, replacement, options) {
    if (!options.regex) return replacement;
    const { re } = this.findAll(query, options);
    const text = this.doc.lines.join("\n");
    const one = new RegExp(re.source, `${re.flags.replace("g", "")}y`);
    one.lastIndex = match.from;
    const replaced = text.replace(one, replacement);
    return replaced.slice(match.from, replaced.length - (text.length - match.to));
  }

  // Replaces the selected match and moves to the next one.
  replaceOne(query, replacement, options = {}) {
    const { matches } = this.findAll(query, options);
    const current = matches.find((m) => m.from === this.from && m.to === this.to);
    if (current) {
      const text = this.replacementFor(current, query, replacement, options);
      this.change(current.from, current.to, text, null, "other");
    }
    return this.findNext(query, options);
  }

  // Replaces every match in one undoable step. Answers how many. All of them, not the first
  // MAX_MATCHES the highlighting keeps, in one pass of the regex over the whole text, so a
  // lookaround or `^` sees its context (and `^` inserts at every line start).
  replaceAll(query, replacement, options = {}) {
    const { re } = this.findAll(query, options);
    if (!re) return 0;
    const text = this.doc.lines.join("\n");
    let count = 0;
    let first = -1;
    let last = -1;
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      count++;
      if (first < 0) first = m.index;
      last = m.index + m[0].length;
    }
    if (!count) return 0;
    const out = text.replace(new RegExp(re.source, re.flags), options.regex ? replacement : () => replacement);
    // Only what lies between the first match and the last one changes.
    this.change(first, last, out.slice(first, out.length - (text.length - last)), { anchor: first }, "other");
    return count;
  }

  // ---- brackets ----

  // The bracket next to the cursor and its partner: { from, to } where `to` is null when it
  // has none. `skip(pos)` says a position is inside a string or comment.
  matchBracket(skip = null) {
    const { doc } = this;
    const pos = this.head;
    for (const at of [pos - 1, pos]) {
      const ch = doc.charAt(at);
      const forward = Boolean(OPENERS[ch]);
      if (!forward && !CLOSERS[ch]) continue;
      if (skip?.(at)) continue;
      const other = forward ? OPENERS[ch] : CLOSERS[ch];
      const dir = forward ? 1 : -1;
      let depth = 0;
      for (let p = at + dir, n = 0; p >= 0 && p < doc.length && n < BRACKET_SCAN; p += dir, n++) {
        const c = doc.charAt(p);
        if (c === ch) {
          if (!skip?.(p)) depth++;
        } else if (c === other && !skip?.(p)) {
          if (depth === 0) return { from: at, to: p };
          depth--;
        }
      }
      return { from: at, to: null };
    }
    return null;
  }
}

// Where a position goes after `change` ({ from, to, length }) replaced [from, to). One at the
// edit's place stays before the inserted text, or goes after it with `after`; one inside the
// replaced text goes to its end.
export function mapPos(pos, change, after = true) {
  const { from, to, length } = change;
  if (pos < from) return pos;
  if (pos > to) return pos + length - (to - from);
  if (pos === to && to > from) return from + length;
  return after ? from + length : from;
}

function isHighSurrogate(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0xd800 && c <= 0xdbff;
}

function isLowSurrogate(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0xdc00 && c <= 0xdfff;
}
