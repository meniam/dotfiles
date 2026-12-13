// A tag scanner shared by the HTML preview (files/html.js) and the SVG copy (files/svg.js).
// It reads the source in place: no substring per tag, no lowercased copy of the document.
// Every scan counts the characters it looked at in `work`, so a caller can stop a document
// built to make scanning slow (thousands of unclosed `<a "`) instead of hanging the host.

// The longest tag read; a longer one is text.
export const TAG_LIMIT = 16384;

const isNameStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isName = (c) => isNameStart(c) || (c >= 48 && c <= 57) || c === 45 || c === 46 || c === 58;

export class Scanner {
  constructor(source) {
    this.source = source;
    this.work = 0;
  }

  // The tag at `open` (a `<`): { closing, name (lowercase), attrsStart, attrsEnd, self, end },
  // or null when it isn't one.
  tag(open) {
    const s = this.source;
    let i = open + 1;
    const closing = s.charCodeAt(i) === 47;
    if (closing) i++;
    const nameStart = i;
    if (!isNameStart(s.charCodeAt(i))) return null;
    while (i < s.length && isName(s.charCodeAt(i))) i++;
    const name = s.slice(nameStart, i).toLowerCase();
    const attrsStart = i;
    const stop = Math.min(s.length, open + TAG_LIMIT);
    let quote = 0;
    for (; i < stop; i++) {
      const c = s.charCodeAt(i);
      if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 34 || c === 39) quote = c;
      else if (c === 62) break;
    }
    this.work += i - open + 1;
    if (i >= stop) return null;
    let attrsEnd = i;
    const self = attrsEnd > attrsStart && s.charCodeAt(attrsEnd - 1) === 47;
    if (self) attrsEnd--;
    return { closing, name, attrsStart, attrsEnd, self, end: i + 1 };
  }

  // Where `</name` next starts at or after `from`, any case, or the end.
  closingTag(name, from) {
    const pattern = new RegExp(`</${name}(?=[\\s/>]|$)`, "gi");
    pattern.lastIndex = from;
    const found = pattern.exec(this.source);
    const at = found ? found.index : this.source.length;
    this.work += at - from;
    return at;
  }

  // Where `text` next starts at or after `from`, or -1.
  find(text, from) {
    const at = this.source.indexOf(text, from);
    this.work += (at < 0 ? this.source.length : at) - from;
    return at;
  }
}

// name → value (entities decoded) for a tag's attribute text, at most `max` of them.
export function readAttributes(source, start, end, decode, max = 256) {
  const out = [];
  const pattern = /([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
  const text = source.slice(start, end);
  for (const m of text.matchAll(pattern)) {
    if (out.length >= max) break;
    const raw = m[2] === undefined ? null : /^["']/.test(m[2]) ? m[2].slice(1, -1) : m[2];
    out.push({ name: m[1], lower: m[1].toLowerCase(), value: raw === null ? null : decode(raw) });
  }
  return out;
}

// Numeric and named character references. Out-of-range numbers become U+FFFD, never a throw.
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…",
  mdash: "—", ndash: "–", laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", bull: "•", middot: "·",
  times: "×", divide: "÷", deg: "°", euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", larr: "←", rarr: "→" };

export const codePoint = (code) =>
  Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "�";

export function decodeEntities(text, named = true) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]{1,8}|#\d{1,9}|[a-zA-Z][a-zA-Z0-9]{0,31});?/g, (whole, name) => {
    if (name[0] === "#") return codePoint(name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    return named ? NAMED[name.toLowerCase()] ?? whole : whole;
  });
}
