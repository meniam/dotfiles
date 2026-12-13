// HTML as static Markdown, for the preview (views/pages.js). Herdr has no web view, and the
// preview must not run anything or load anything, so the page is read, not rendered:
// headings, paragraphs, lists, quotes, code, tables, links and emphasis become Markdown;
// scripts, styles, forms, frames and media go, a picture leaves its alt text. Text is
// escaped, so no markup in the page reaches the Markdown renderer as markup. The page itself
// opens in the browser only by an explicit action in the viewer.
//
// The conversion runs in steps (HtmlPreview.step) under a time budget per step and a work
// budget for the whole page, so a large or hostile page stops early rather than holding
// the UI thread.
import { Scanner, decodeEntities, readAttributes } from "./markup.js";

export { decodeEntities };

export const MAX_HTML_CHARS = 1024 * 1024;
// The preview stops after this much Markdown; the source and the browser show the rest.
export const MAX_PREVIEW_CHARS = 400000;
// Characters the scanner may look at, as a multiple of the page's length (plus a floor).
export const WORK_FACTOR = 8;
export const MAX_DEPTH = 8;
export const MAX_TABLE_ROWS = 500;
export const MAX_TABLE_COLUMNS = 32;
export const MAX_CELL_CHARS = 500;

const DROP = new Set(["script", "style", "noscript", "template", "iframe", "frame", "frameset", "object", "embed", "applet",
  "canvas", "svg", "math", "audio", "video", "picture", "map", "form", "button", "select", "textarea", "head", "dialog"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "template"]);
const BLOCK = new Set(["p", "div", "section", "article", "main", "header", "footer", "nav", "aside", "figure", "figcaption",
  "address", "details", "summary", "dl", "dt", "dd", "fieldset", "legend", "center", "body", "html"]);

// Text that Markdown shows as written: its markup characters escaped, `<` as an entity.
export const escapeMarkdown = (text) =>
  text.replace(/[\\`*_{}[\]()#+!|~>-]/g, "\\$&").replace(/</g, "&lt;").replace(/^(\s*\d+)\./gm, "$1\\.");

// A link Markdown may make clickable: web, mail, or a fragment of this page. Others are text.
const safeLink = (href) => {
  const value = (href ?? "").trim();
  if (value.length > 2048) return null;
  if (/^https?:\/\/[^\s<>]+$/i.test(value) || /^mailto:[^\s<>]+$/i.test(value)) return value;
  if (/^#[^\s<>]*$/.test(value)) return value;
  return null;
};

// A fence longer than any run of backticks in the code.
export function fenced(code, lang) {
  let longest = 0;
  for (const run of code.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${/^[\w+-]{1,32}$/.test(lang) ? lang : ""}\n${code}\n${fence}`;
}

export class HtmlPreview {
  constructor(html) {
    const source = String(html ?? "");
    this.truncated = source.length > MAX_HTML_CHARS;
    this.source = this.truncated ? source.slice(0, MAX_HTML_CHARS) : source;
    this.scan = new Scanner(this.source);
    this.budget = this.source.length * WORK_FACTOR + 100000;
    this.pos = 0;
    this.done = false;
    this.finished = false;
    this.blocks = [];
    this.length = 0;
    this.line = "";
    this.title = null;
    this.drop = 0;
    this.pre = 0;
    this.preText = "";
    this.preLang = "";
    this.lists = [];
    this.quote = 0;
    this.heading = 0;
    this.link = null;
    this.table = null;
    this.cell = null;
    this.lastList = false;
    this.stopped = null;
  }

  // Converts until `ms` milliseconds pass. Returns whether the page is through.
  step(ms = Infinity) {
    const until = Date.now() + ms;
    let n = 0;
    while (!this.done) {
      this.token();
      if (this.scan.work > this.budget) this.stop("This page is too complex to preview in full; Source shows all of it.");
      if ((++n & 31) === 0 && Date.now() >= until) break;
    }
    if (this.done && !this.finished) this.finish();
    return this.done;
  }

  stop(reason) {
    this.done = true;
    this.truncated = true;
    this.stopped ??= reason;
  }

  result() {
    return { markdown: this.blocks.join("\n\n"), title: this.title, truncated: this.truncated, stopped: this.stopped };
  }

  // One piece of the source: text up to the next `<`, or one tag.
  token() {
    const s = this.source;
    if (this.pos >= s.length) {
      this.done = true;
      return;
    }
    const open = this.scan.find("<", this.pos);
    if (open < 0 || open > this.pos) {
      const end = open < 0 ? s.length : open;
      this.text(s.slice(this.pos, end));
      this.pos = end;
      return;
    }
    if (s.startsWith("<!--", open)) {
      const close = this.scan.find("-->", open + 4);
      this.pos = close < 0 ? s.length : close + 3;
      return;
    }
    if (s.startsWith("<!", open) || s.startsWith("<?", open)) {
      const close = this.scan.find(">", open + 2);
      this.pos = close < 0 ? s.length : close + 1;
      return;
    }
    const tag = this.scan.tag(open);
    if (!tag) {
      this.text("<");
      this.pos = open + 1;
      return;
    }
    this.pos = tag.end;
    if (!tag.closing && !tag.self && RAW.has(tag.name)) {
      const end = this.scan.closingTag(tag.name, this.pos);
      const body = s.slice(this.pos, end);
      this.pos = end;
      if (tag.name === "title") this.title ??= decodeEntities(body.slice(0, 1000)).replace(/\s+/g, " ").trim().slice(0, 200) || null;
      else if (tag.name === "xmp") this.text(body);
      // The rest (scripts, styles, templates) is skipped whole; its closing tag ends nothing.
      if (!["xmp", "title"].includes(tag.name) && end < s.length) {
        const close = this.scan.tag(end);
        if (close) this.pos = close.end;
      }
      return;
    }
    this.element(tag);
  }

  append(text) {
    if (this.cell) {
      if (this.cell.text.length < MAX_CELL_CHARS) this.cell.text += text;
    } else this.line += text;
  }

  text(raw) {
    if (this.drop) return;
    const text = decodeEntities(raw);
    if (this.pre) this.preText += text;
    else this.append(escapeMarkdown(text.replace(/\s+/g, " ")));
  }

  push(block, listItem = false) {
    if (this.finished && this.stopped) return;
    if (this.length + block.length > MAX_PREVIEW_CHARS) return this.stop("The preview stops here; Source shows the rest.");
    this.length += block.length + 2;
    if (listItem && this.lastList && this.blocks.length) this.blocks[this.blocks.length - 1] += `\n${block}`;
    else this.blocks.push(block);
    this.lastList = listItem;
  }

  prefix() {
    return "> ".repeat(Math.min(this.quote, MAX_DEPTH));
  }

  flush() {
    const text = this.line.replace(/[ \t]+/g, " ").trim();
    this.line = "";
    if (!text) return;
    let out = text;
    const lists = this.lists;
    if (this.heading) out = `${"#".repeat(this.heading)} ${text}`;
    else if (lists.length) {
      const list = lists[lists.length - 1];
      const indent = "   ".repeat(Math.min(lists.length, MAX_DEPTH) - 1);
      if (list.fresh) {
        list.fresh = false;
        out = `${indent}${list.ordered ? `${list.n}.` : "-"} ${text}`;
      } else out = `${indent}   ${text}`;
    }
    this.push(this.prefix() + out, lists.length > 0);
  }

  element({ closing, name: tag, attrsStart, attrsEnd, self }) {
    const attrs = () => {
      const out = {};
      for (const a of readAttributes(this.source, attrsStart, attrsEnd, decodeEntities, 64)) out[a.lower] = a.value ?? "";
      return out;
    };
    if (DROP.has(tag)) {
      if (!self && !VOID.has(tag)) this.drop = Math.max(0, this.drop + (closing ? -1 : 1));
      return;
    }
    if (this.drop) return;
    if (tag === "pre") {
      if (!closing) {
        this.flush();
        if (this.pre++ === 0) {
          this.preText = "";
          this.preLang = "";
        }
      } else if (this.pre && --this.pre === 0) {
        const prefix = this.prefix();
        this.push(prefix + fenced(this.preText.replace(/^\n/, "").replace(/\s+$/, ""), this.preLang).replace(/\n/g, `\n${prefix}`));
      }
      return;
    }
    if (this.pre) {
      if (tag === "code" && !closing) this.preLang ||= /language-([\w+-]+)/.exec(attrs().class ?? "")?.[1] ?? "";
      else if (tag === "br") this.preText += "\n";
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      this.flush();
      this.heading = closing ? 0 : Number(tag[1]);
      return;
    }
    if (tag === "br") return this.append(this.cell ? " " : "  \n");
    if (tag === "hr") {
      this.flush();
      return this.push(`${this.prefix()}---`);
    }
    if (tag === "blockquote") {
      this.flush();
      this.quote = Math.max(0, Math.min(1000, this.quote + (closing ? -1 : 1)));
      return;
    }
    if (tag === "ul" || tag === "ol") {
      this.flush();
      if (closing) this.lists.pop();
      else if (this.lists.length < 1000) this.lists.push({ ordered: tag === "ol", n: Math.max(0, Math.min(1e9, (Number(attrs().start) || 1) - 1)), fresh: false });
      return;
    }
    if (tag === "li") {
      this.flush();
      const list = this.lists[this.lists.length - 1];
      if (!closing && list) {
        list.n++;
        list.fresh = true;
      }
      return;
    }
    if (tag === "table") {
      this.flush();
      if (closing && this.table?.depth === 1) this.closeCell();
      if (!closing && !this.table) this.table = { rows: [], dropped: false, depth: 1 };
      else if (!closing) this.table.depth++;
      else if (this.table && --this.table.depth === 0) {
        this.push(tableMarkdown(this.table, this.prefix()));
        this.table = null;
      }
      return;
    }
    const table = this.table;
    if (table && tag === "tr") {
      this.closeCell();
      if (closing) return;
      if (table.rows.length < MAX_TABLE_ROWS) table.rows.push([]);
      else table.full = table.dropped = true;
      return;
    }
    if (table && (tag === "td" || tag === "th")) {
      // HTML lets a cell end at the next one: an open cell closes first.
      this.closeCell();
      if (!closing) {
        if (!table.rows.length) table.rows.push([]);
        this.cell = { text: "" };
      }
      return;
    }
    if (tag === "a") {
      if (!closing) {
        const href = safeLink(attrs().href);
        this.link = href ? { href, from: this.cell ? this.cell.text.length : this.line.length } : null;
        if (this.link) this.append("[");
      } else if (this.link) {
        const target = this.link.href.replace(/[()\\]/g, (c) => `\\${c}`);
        const empty = (this.cell ? this.cell.text : this.line).length === this.link.from + 1;
        this.append(`${empty ? escapeMarkdown(this.link.href) : ""}](${target})`);
        this.link = null;
      }
      return;
    }
    if (tag === "img") {
      const alt = (attrs().alt ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (alt) this.append(`*\\[image: ${escapeMarkdown(alt)}\\]*`);
      return;
    }
    if (tag === "strong" || tag === "b") return this.append("**");
    if (tag === "em" || tag === "i") return this.append("*");
    if (tag === "code" || tag === "kbd" || tag === "samp") return this.append("`");
    if (tag === "del" || tag === "s" || tag === "strike") return this.append("~~");
    if (BLOCK.has(tag)) this.flush();
  }

  closeCell() {
    const table = this.table;
    if (!this.cell || !table) return;
    const row = table.rows[table.rows.length - 1];
    if (table.full) {
      // Past the row limit the cell's text is read and let go.
    } else if (row.length < MAX_TABLE_COLUMNS) row.push(this.cell.text.replace(/\s+/g, " ").trim());
    else table.dropped = true;
    this.cell = null;
  }

  // What's left open when the page ends (or the preview stops) is closed off.
  finish() {
    this.finished = true;
    const stopped = this.stopped;
    this.stopped = null;
    this.flush();
    if (this.pre && this.preText) this.push(fenced(this.preText.replace(/\s+$/, ""), this.preLang));
    this.closeCell();
    if (this.table?.rows.length) this.push(tableMarkdown(this.table, this.prefix()));
    this.stopped = stopped ?? this.stopped;
    this.done = true;
  }
}

// Rows are bounded while they're read (MAX_TABLE_ROWS × MAX_TABLE_COLUMNS, MAX_CELL_CHARS
// each), so padding a ragged table out to a rectangle is bounded too.
function tableMarkdown(table, prefix) {
  const body = table.rows.filter((row) => row.length);
  if (!body.length) return "";
  let columns = 0;
  for (const row of body) columns = Math.max(columns, row.length);
  const line = (row) => `${prefix}| ${Array.from({ length: columns }, (_, i) => row[i] || " ").join(" | ")} |`;
  const out = [line(body[0]), `${prefix}|${" --- |".repeat(columns)}`];
  for (let i = 1; i < body.length; i++) out.push(line(body[i]));
  if (table.dropped) out.push(`${prefix}*\\(table cut short in the preview\\)*`);
  return out.join("\n");
}

// The whole page at once, for tests and small pages.
export function htmlToMarkdown(html) {
  const preview = new HtmlPreview(html);
  preview.step();
  return preview.result();
}
