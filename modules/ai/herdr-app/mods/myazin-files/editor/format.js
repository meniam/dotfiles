// Markdown formatting commands over an EditorCore: bold, italic, inline code, strike, links,
// bullet, numbered and task lists. Each is one undo step over every selection, and the same
// command again takes the formatting off. Pure: no Herdr, no drawing (views/editor.js binds the
// keys).

export const INLINE = { bold: "**", italic: "*", code: "`", strike: "~~" };

const URL_LIKE = /^(?:https?:\/\/|mailto:)\S+$/i;
const LINK = /^\[([^\]\n]*)\]\(([^)\n]*)\)$/;

// The run of `ch` that ends at `pos` (backward) or starts there (forward).
function runOf(doc, pos, ch, backward) {
  let n = 0;
  if (backward) while (pos - n - 1 >= 0 && doc.charAt(pos - n - 1) === ch) n++;
  else while (pos + n < doc.length && doc.charAt(pos + n) === ch) n++;
  return n;
}

const leadRun = (text, ch) => {
  let n = 0;
  while (n < text.length && text[n] === ch) n++;
  return n;
};
const tailRun = (text, ch) => {
  let n = 0;
  while (n < text.length && text[text.length - 1 - n] === ch) n++;
  return n;
};

// Whether a run of `count` asterisks holds italic's one (1 or 3) or bold's two (2 or 3).
const holds = (marker, count) => (marker === "*" ? count % 2 === 1 : marker === "**" ? count >= 2 : count >= marker.length);

// One selection, the main one, as eachRange hands it over.
function toggleOne(ed, marker) {
  const { doc } = ed;
  const m = marker.length;
  let from = ed.from;
  let to = ed.to;
  // A bare cursor inside a word formats the word.
  if (from === to) {
    const w = ed.wordAt(from);
    if (w.from < from && from < w.to && /[\p{L}\p{N}_]/u.test(doc.slice(w.from, w.to))) {
      from = w.from;
      to = w.to;
    }
  }
  const ch = marker[0];
  const same = marker === "*" || marker === "**";
  const before = same ? runOf(doc, from, ch, true) : doc.slice(Math.max(0, from - m), from) === marker ? m : 0;
  const after = same ? runOf(doc, to, ch, false) : doc.slice(to, to + m) === marker ? m : 0;
  // Markers just outside the selection: off.
  if (holds(marker, before) && holds(marker, after) && (from !== to || before === after)) {
    const inner = doc.slice(from, to);
    const cursor = ed.from === ed.to && from === to;
    ed.change(from - m, to + m, inner, cursor ? { anchor: from - m } : { anchor: from - m, head: to - m });
    return;
  }
  const text = doc.slice(from, to);
  // Markers just inside it: off.
  if (text.length >= m * 2) {
    const lead = same ? leadRun(text, ch) : text.startsWith(marker) ? m : 0;
    const tail = same ? tailRun(text, ch) : text.endsWith(marker) ? m : 0;
    if (holds(marker, lead) && holds(marker, tail) && text.length > m * 2) {
      const inner = text.slice(m, text.length - m);
      ed.change(from, to, inner, { anchor: from, head: from + inner.length });
      return;
    }
  }
  if (from === to) {
    ed.change(from, to, marker + marker, { anchor: from + m });
    return;
  }
  ed.change(from, to, marker + text + marker, { anchor: from + m, head: to + m });
}

export function toggleInline(ed, kind) {
  const marker = INLINE[kind];
  if (!marker) return false;
  const before = ed.version;
  ed.eachRange(() => toggleOne(ed, marker));
  return ed.version !== before;
}

// [text](url): the selection becomes the text and "url" is selected to type over. A selected
// web address becomes the target instead, with the cursor in the brackets. A whole link
// selected goes back to its text.
function linkOne(ed) {
  const { doc } = ed;
  const from = ed.from;
  const to = ed.to;
  const text = doc.slice(from, to);
  const whole = LINK.exec(text);
  if (whole) {
    ed.change(from, to, whole[1], { anchor: from, head: from + whole[1].length });
    return;
  }
  if (text.includes("\n")) return;
  if (URL_LIKE.test(text)) {
    ed.change(from, to, `[](${text})`, { anchor: from + 1 });
    return;
  }
  const out = `[${text}](url)`;
  const at = from + text.length + 3;
  ed.change(from, to, out, { anchor: at, head: at + 3 });
}

export function toggleLink(ed) {
  const before = ed.version;
  ed.eachRange(() => linkOne(ed));
  return ed.version !== before;
}

const MARK = /^(\s*)(?:([-*+])\s\[([ xX])\]\s|([-*+])\s|(\d{1,9})[.)]\s)?/;

function lineKind(line) {
  const m = MARK.exec(line);
  const kind = m[2] ? "task" : m[4] ? "bullet" : m[5] ? "numbered" : null;
  return { indent: m[1], kind, rest: line.slice(m[0].length) };
}

// Bullets, numbers or task boxes on the lines the selections touch: on, or off when every
// touched line that has text already has them. Blank lines between are left alone.
export function toggleList(ed, kind) {
  if (!["bullet", "numbered", "task"].includes(kind)) return false;
  const { doc } = ed;
  const lines = [];
  for (const g of ed.lineGroups()) for (let i = g.first; i <= g.last; i++) lines.push(i);
  const filled = lines.filter((i) => doc.line(i).trim());
  const targets = new Set(filled.length ? filled : lines);
  const off = [...targets].every((i) => lineKind(doc.line(i)).kind === kind);
  let n = 0;
  const before = ed.version;
  ed.editSelectedLines((text, i) => {
    if (!targets.has(i)) return text;
    const { indent, rest } = lineKind(text);
    if (off) return indent + rest;
    n++;
    const mark = kind === "bullet" ? "- " : kind === "task" ? "- [ ] " : `${n}. `;
    return indent + mark + rest;
  });
  return ed.version !== before;
}

// The command a format action names: "bold", "italic", "code", "strike", "link", "bullet",
// "numbered", "task".
export function applyFormat(ed, name) {
  if (name in INLINE) return toggleInline(ed, name);
  if (name === "link") return toggleLink(ed);
  return toggleList(ed, name);
}
