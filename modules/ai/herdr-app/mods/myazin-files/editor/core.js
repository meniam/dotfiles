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

  setSelection(anchor, head = anchor, { keepGoal = false } = {}) {
    this.anchor = this.doc.clamp(anchor);
    this.head = this.doc.clamp(head);
    if (!keepGoal) this.goal = null;
    this.sealed = true;
  }

  // ---- the one way text changes ----

  // Replaces [from, to) with `text` and puts the selection at `sel` (default: after the
  // insert). `kind` "type" and "delete" join the previous step when they continue it.
  change(from, to, text, sel = null, kind = "other") {
    const before = { anchor: this.anchor, head: this.head };
    const removed = this.doc.replace(from, to, text);
    this.version++;
    this.changes.push({ from, to, length: text.length });
    const after = sel ?? { anchor: from + text.length, head: from + text.length };
    this.anchor = after.anchor;
    this.head = after.head ?? after.anchor;
    this.goal = null;
    this.redoStack = [];
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && !this.sealed && kind !== "other" && top.kind === kind && now - top.at < MERGE_MS && this.joins(top, from, to, text, removed)) {
      top.at = now;
      top.after = { anchor: this.anchor, head: this.head };
      return removed;
    }
    this.undoStack.push({ id: ++this.ids, from, removed, inserted: text, before, after: { anchor: this.anchor, head: this.head }, kind, at: now });
    if (this.undoStack.length > HISTORY) this.undoStack.shift();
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
    this.doc.replace(step.from, step.from + step.inserted.length, step.removed);
    this.changes.push({ from: step.from, to: step.from + step.inserted.length, length: step.removed.length });
    this.version++;
    this.redoStack.push(step);
    this.anchor = step.before.anchor;
    this.head = step.before.head;
    this.goal = null;
    this.sealed = true;
    return true;
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return false;
    this.doc.replace(step.from, step.from + step.removed.length, step.inserted);
    this.changes.push({ from: step.from, to: step.from + step.removed.length, length: step.inserted.length });
    this.version++;
    this.undoStack.push(step);
    this.anchor = step.after.anchor;
    this.head = step.after.head;
    this.goal = null;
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
    if (this.autoClose && from === to && OPENERS[ch] && (!next || isSpace(next) || CLOSERS[next] || ",;:".includes(next))) {
      return this.change(from, to, ch + OPENERS[ch], { anchor: from + 1 }, "type");
    }
    if (this.autoClose && from === to && QUOTES.has(ch) && !isWord(prev) && prev !== ch && (!next || isSpace(next) || CLOSERS[next] || ",;:".includes(next))) {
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
    const { doc } = this;
    const { line, col } = doc.lineCol(pos);
    if (this.goal === null) this.goal = visualCol(doc.line(line), col, this.tabSize);
    const next = line + step;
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
    const a = place(this.anchor);
    const h = place(this.head);
    const removed = doc.slice(from, to);
    const text = fresh.join("\n");
    if (text === removed) return;
    this.change(from, to, text, { anchor: from, head: from }, kind);
    const back = (p) => doc.posOf(p.line, p.col);
    this.anchor = back(a);
    this.head = back(h);
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.after = { anchor: this.anchor, head: this.head };
  }

  // Tab: with a selection over lines, indents them; else inserts an indent at the cursor.
  indent() {
    const { doc } = this;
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
    const { first, last } = this.selectedLines();
    this.editLines(first, last, (text) => {
      const indent = leading(text);
      return indent ? this.outdented(indent) + text.slice(indent.length) : text;
    });
  }

  // Alt-Up and Alt-Down: the selected lines swap with the line above or below.
  moveLines(dir) {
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
    if (!this.empty) return this.selectedText();
    const line = this.doc.lineAt(this.head);
    this.lineCopy = this.doc.line(line) + "\n";
    return this.lineCopy;
  }

  cut() {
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
    if (this.empty && this.lineCopy && clean === this.lineCopy) {
      const { doc } = this;
      const start = doc.lineStart(doc.lineAt(this.head));
      return this.change(start, start, clean, { anchor: this.head + clean.length }, "other");
    }
    this.change(this.from, this.to, clean, null, "other");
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

function isHighSurrogate(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0xd800 && c <= 0xdbff;
}

function isLowSurrogate(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0xdc00 && c <= 0xdfff;
}
