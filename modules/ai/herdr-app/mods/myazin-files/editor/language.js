// language.js: colours for the editor from Lezer's parsers (vendor/lezer.js, built by
// modules/ai/herdr-app/build/lezer). A file's parser is picked by its name; the tree is
// parsed as far as the screen needs at once and the rest of the way in small steps, and an
// edit reparses only around itself.
import { Tree, TreeFragment, grammars, highlightTree, parseMixed, tagHighlighter, tags as t } from "../vendor/lezer.js";
import { fenceLanguage, tokenizeLine } from "../syntax.js";

// ---- which parser ----

const made = new Map();
const once = (name, build) => {
  if (!made.has(name)) made.set(name, build());
  return made.get(name);
};

// Each builder loads its grammar on first use (see vendor/lezer.js).
const PARSERS = {
  js: () => grammars.javascript(),
  jsx: () => grammars.javascript().configure({ dialect: "jsx" }),
  ts: () => grammars.javascript().configure({ dialect: "ts" }),
  tsx: () => grammars.javascript().configure({ dialect: "ts jsx" }),
  css: () => grammars.css(),
  scss: () => grammars.sass(),
  sass: () => grammars.sass().configure({ dialect: "indented" }),
  html: () =>
    grammars.html().configure({
      wrap: grammars.htmlNesting()([
        { tag: "script", attrs: scriptIsJs, parser: parserFor("js") },
        { tag: "style", parser: parserFor("css") },
      ]),
    }),
  php: () =>
    grammars.php().configure({
      top: "Template",
      wrap: parseMixed((node) => (node.type.isTop ? { parser: parserFor("html"), overlay: (n) => n.name === "Text" } : null)),
    }),
  markdown: () =>
    grammars.markdown().configure([
      grammars.markdownGFM(),
      // No htmlParser: parsing every HTML block inside markdown with the HTML grammar took a
      // second in QuickJS for a transcript of HTML lines, and live mode hides the tags anyway.
      grammars.markdownCode()({ codeParser: (info) => parserFor(fenceName(info)) }),
      MARKDOWN_MORE,
      { wrap: parseMixed((node) => (node.name === "FrontmatterText" ? { parser: parserFor("yaml") } : null)) },
    ]),
  python: () => grammars.python(),
  json: () => grammars.json(),
  yaml: () => grammars.yaml(),
  xml: () => grammars.xml(),
  go: () => grammars.go(),
  rust: () => grammars.rust(),
};

// ---- markdown beyond GFM ----

// What Obsidian notes and agent files use and GFM lacks:
//   Frontmatter   YAML between `---` lines at the very top (SKILL.md, notes)
//   WikiLink      `[[Note]]`, `[[Note#Heading|shown]]`, `![[embed]]`
//   FootnoteRef   `[^1]` in the text; FootnoteDef `[^1]: the note` on a line of its own
const MARKDOWN_MORE = {
  defineNodes: [
    { name: "Frontmatter", block: true },
    { name: "FrontmatterMark", style: t.processingInstruction },
    "FrontmatterText",
    { name: "WikiLink", style: t.link },
    { name: "WikiMark", style: t.processingInstruction },
    "WikiTarget",
    { name: "FootnoteRef", style: t.link },
    { name: "FootnoteDef", block: true },
    { name: "FootnoteLabel", style: t.link },
  ],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx, line) {
        if (cx.lineStart !== 0 || !/^---[ \t]*$/.test(line.text)) return false;
        // Only with its closing line: a lone `---` at the top is a rule.
        const head = cx.input.read(0, Math.min(cx.input.length, 65536));
        const close = /\n(---|\.\.\.)[ \t]*(?:\n|$)/.exec(head);
        if (!close) return false;
        const closeAt = close.index + 1;
        const end = closeAt + close[1].length;
        const textFrom = line.text.length + 1;
        const children = [cx.elt("FrontmatterMark", 0, 3)];
        if (close.index > textFrom) children.push(cx.elt("FrontmatterText", textFrom, close.index));
        children.push(cx.elt("FrontmatterMark", closeAt, end));
        while (cx.lineStart < closeAt && cx.nextLine());
        cx.nextLine();
        cx.addElement(cx.elt("Frontmatter", 0, end, children));
        return true;
      },
    },
    {
      name: "FootnoteDef",
      before: "LinkReference",
      parse(cx, line) {
        const m = /^\[\^([^\]\s]+)\]:[ \t]?/.exec(line.text);
        if (!m || line.indent > 3) return false;
        const from = cx.lineStart;
        const kids = [cx.elt("FootnoteLabel", from, from + m[0].trimEnd().length)];
        kids.push(...cx.parser.parseInline(line.text.slice(m[0].length), from + m[0].length));
        let end = from + line.text.length;
        // Indented lines after it go on with the note, across a blank line too.
        const indented = (text) => /^( {2,}|\t)\S/.test(text);
        while (cx.nextLine()) {
          if (!line.text.trim()) {
            if (indented(cx.peekLine())) continue;
            break;
          }
          if (!indented(line.text)) break;
          kids.push(...cx.parser.parseInline(line.text, cx.lineStart));
          end = cx.lineStart + line.text.length;
        }
        cx.addElement(cx.elt("FootnoteDef", from, end, kids));
        return true;
      },
    },
  ],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        const bang = next === 33;
        if (!(bang || next === 91)) return -1;
        const at = bang ? pos + 1 : pos;
        if (cx.char(at) !== 91 || cx.char(at + 1) !== 91) return -1;
        const m = /^\[\[([^[\]\n|]+)(\|[^[\]\n]*)?\]\]/.exec(cx.slice(at, cx.end));
        if (!m) return -1;
        const end = at + m[0].length;
        const kids = [cx.elt("WikiMark", pos, at + 2)];
        // With `|shown`, the target before it hides; without, the target is what shows.
        if (m[2]) kids.push(cx.elt("WikiTarget", at + 2, at + 3 + m[1].length));
        kids.push(cx.elt("WikiMark", end - 2, end));
        return cx.addElement(cx.elt("WikiLink", pos, end, kids));
      },
    },
    {
      name: "FootnoteRef",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 91 || cx.char(pos + 1) !== 94) return -1;
        const m = /^\[\^([^\]\s]+)\]/.exec(cx.slice(pos, cx.end));
        if (!m) return -1;
        return cx.addElement(cx.elt("FootnoteRef", pos, pos + m[0].length));
      },
    },
  ],
};

// A footnote's label as superscript, `[^12]` as ¹², or `[label]` when it isn't a number.
const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";
export const footnoteMark = (label) => (/^\d+$/.test(label) ? [...label].map((d) => SUPERSCRIPT[d]).join("") : `[${label}]`);

// A callout's kind, `> [!warning]`, as one of Obsidian's families: its colour and icon.
const CALLOUTS = {
  note: ["note", "blue", "pencil"],
  abstract: ["abstract", "cyan", "list"], summary: ["abstract", "cyan", "list"], tldr: ["abstract", "cyan", "list"],
  info: ["info", "blue", "info"],
  todo: ["todo", "blue", "circle-check"],
  tip: ["tip", "cyan", "flame"], hint: ["tip", "cyan", "flame"], important: ["tip", "cyan", "flame"],
  success: ["success", "green", "check"], check: ["success", "green", "check"], done: ["success", "green", "check"],
  question: ["question", "yellow", "circle-help"], help: ["question", "yellow", "circle-help"], faq: ["question", "yellow", "circle-help"],
  warning: ["warning", "yellow", "triangle-alert"], caution: ["warning", "yellow", "triangle-alert"], attention: ["warning", "yellow", "triangle-alert"],
  failure: ["failure", "red", "close"], fail: ["failure", "red", "close"], missing: ["failure", "red", "close"],
  danger: ["danger", "red", "zap"], error: ["danger", "red", "zap"],
  bug: ["bug", "red", "circle-x"],
  example: ["example", "purple", "list"],
  quote: ["quote", "gray", "quote"], cite: ["quote", "gray", "quote"],
};
const CALLOUT = /^[ \t]*>[ \t]*\[!([A-Za-z-]+)\]([+-]?)[ \t]*(.*)$/;

function scriptIsJs(attrs) {
  const type = (attrs.type ?? "").toLowerCase();
  return !type || type === "module" || /^(text|application)\/(x-)?(java|ecma)script$/.test(type);
}

export function parserFor(name) {
  return name && PARSERS[name] ? once(name, PARSERS[name]) : null;
}

const EXTENSIONS = {
  js: "js", mjs: "js", cjs: "js", jsx: "jsx",
  ts: "ts", mts: "ts", cts: "ts", tsx: "tsx",
  css: "css", less: "css", scss: "scss", sass: "sass",
  html: "html", htm: "html", xhtml: "html", vue: "html", svelte: "html",
  php: "php", phtml: "php",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  py: "python", pyi: "python", pyw: "python",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json",
  yaml: "yaml", yml: "yaml",
  xml: "xml", svg: "xml", plist: "xml", xsd: "xml", xsl: "xml",
  go: "go", rs: "rust",
};

// A fence's info string, `ts` or `typescript title="x"`, as a language here.
const FENCES = { javascript: "js", typescript: "ts", py: "python", yml: "yaml", rs: "rust", golang: "go", md: "markdown", shell: null };
function fenceName(info) {
  const word = String(info).trim().split(/[\s{]/)[0].toLowerCase();
  if (word in FENCES) return FENCES[word];
  return EXTENSIONS[word] ?? (PARSERS[word] ? word : null);
}

// `@path`, the way Claude Code's CLAUDE.md pulls in another file: `@AGENTS.md`,
// `@~/.agents/AGENTS.md`, `@docs/setup.md`. A word starting with @, after a space or at the
// line's start, with a slash or a file extension; not an address like `me@host`.
const MENTION = /(^|[\s(])@((?:~|\.{1,2})?\/?[\w.-]+(?:\/[\w.-]+)*)/g;
const isMentionPath = (path) => /\//.test(path) || /\.[A-Za-z0-9]+$/.test(path);

// `@path` mentions in a line, outside code and links: [{ from, to, path }], columns.
function mentionsIn(tree, doc, line) {
  const text = doc.line(line);
  if (!text.includes("@")) return [];
  const start = doc.lineStart(line);
  const out = [];
  for (const m of text.matchAll(MENTION)) {
    const path = m[2].replace(/[.,;:]+$/, "");
    if (!isMentionPath(path)) continue;
    const from = m.index + m[1].length;
    let inside = false;
    for (let node = tree.resolveInner(start + from, 1); node; node = node.parent)
      if (/^(InlineCode|CodeText|FencedCode|CodeBlock|Link|URL|Autolink|HTMLTag|HTMLBlock|WikiLink|Frontmatter)$/.test(node.name)) inside = true;
    if (!inside) out.push({ from, to: from + 1 + path.length, path });
  }
  return out;
}

// The runs of a fenced block whose language has no Lezer parser, from syntax.js's lexer, by
// line: { from, to, kind }. A block with a parser is coloured by the tree.
const fenceWord = (doc, node) => {
  const info = node.getChild("CodeInfo");
  return info ? doc.slice(info.from, info.to).trim().split(/[\s{]/)[0].toLowerCase() : "";
};

function lexFence(doc, node, lexed) {
  const word = fenceWord(doc, node);
  if (!word || parserFor(fenceName(word))) return;
  const language = fenceLanguage(word);
  const first = doc.lineAt(node.from) + 1;
  let last = doc.lineAt(node.to);
  if (/^\s*(```|~~~)/.test(doc.line(last)) && last >= first) last--;
  let state = null;
  for (let line = first; line <= last; line++) {
    const result = tokenizeLine(doc.line(line), language, state);
    state = result.state;
    const runs = [];
    let at = 0;
    for (const run of result.runs) {
      if (run.kind) runs.push({ from: at, to: at + run.text.length, kind: run.kind });
      at += run.text.length;
    }
    lexed.set(line, runs);
  }
}

export function languageOf(path) {
  const name = path.split("/").pop().toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return EXTENSIONS[ext] ?? null;
}

// What Enter and Tab need to know about a language.
export function languageTraits(language) {
  return {
    colonIndent: language === "python" || language === "yaml",
    fallbackIndent: language === "go" ? "\t" : language === "python" || language === "php" || language === "rust" ? "    " : "  ",
  };
}

// ---- colours ----

// Lezer's tags to a few names; views/editor.js gives each a colour from the theme.
const HIGHLIGHT = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier, t.self], class: "keyword" },
  { tag: [t.string, t.special(t.string), t.docString, t.character, t.attributeValue, t.regexp], class: "string" },
  { tag: [t.escape, t.color, t.special(t.variableName)], class: "constant" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.quote], class: "comment" },
  { tag: [t.number, t.integer, t.float, t.unit], class: "number" },
  { tag: [t.bool, t.null, t.atom, t.constant(t.variableName), t.standard(t.variableName)], class: "constant" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName],
    class: "function",
  },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], class: "type" },
  { tag: [t.tagName], class: "tag" },
  { tag: [t.attributeName], class: "attribute" },
  { tag: [t.propertyName, t.definition(t.propertyName), t.labelName], class: "property" },
  { tag: [t.heading], class: "heading" },
  { tag: [t.strong], class: "strong" },
  { tag: [t.emphasis], class: "emphasis" },
  { tag: [t.strikethrough], class: "strike" },
  { tag: [t.link, t.url], class: "link" },
  { tag: [t.monospace], class: "code" },
  { tag: [t.meta, t.documentMeta, t.annotation, t.processingInstruction, t.contentSeparator], class: "meta" },
  { tag: [t.invalid], class: "invalid" },
]);

// ---- parsing ----

// One file's tree, kept up to date with its edits.
export class Syntax {
  constructor(parser) {
    this.parser = parser;
    this.tree = Tree.empty;
    // How far `tree` is right for the current text.
    this.treeLen = 0;
    this.fragments = [];
    this.work = null;
    this.input = null;
    this.colored = null;
    // Markdown's fences in languages Lezer lacks (bash, toml) take the viewer's lexer.
    this.fences = parser !== null && parser === made.get("markdown");
  }

  // The text changed: `changes` as core.js reports them, in order.
  edit(changes, input) {
    this.input = input;
    this.work = null;
    this.colored = null;
    this.marked = null;
    if (!changes.length) return;
    if (changes.some((c) => c.reset)) {
      this.fragments = [];
      this.treeLen = 0;
      this.tree = Tree.empty;
      return;
    }
    const ranges = changes.map((c) => ({ fromA: c.from, toA: c.to, fromB: c.from, toB: c.from + c.length }));
    for (const range of ranges) {
      this.fragments = TreeFragment.applyChanges(this.fragments, [range]);
      this.treeLen = Math.min(this.treeLen, range.fromA);
    }
  }

  // Parses until the tree covers [0, upto) or `ms` runs out. Answers whether it covers it.
  ensure(upto, ms) {
    if (!this.parser || !this.input) return false;
    upto = Math.min(upto, this.input.length);
    if (this.treeLen >= upto) return true;
    const deadline = Date.now() + ms;
    try {
      this.work ??= this.parser.startParse(this.input, this.fragments);
      while (this.work.parsedPos < upto) {
        const done = this.work.advance();
        if (done) return this.finish(done, this.input.length, false);
        if (Date.now() > deadline) return false;
      }
      // Far enough: cut the parse here for a tree to draw; the rest comes later.
      this.work.stopAt(Math.max(this.work.parsedPos, upto));
      let tree = null;
      while (!(tree = this.work.advance()));
      return this.finish(tree, Math.max(upto, this.work.stoppedAt ?? upto), true);
    } catch (e) {
      console.warn(`myazin-files editor: parse failed: ${e?.message ?? e}`);
      this.parser = null;
      this.work = null;
      return false;
    }
  }

  // Parses on toward the end for `ms`. Answers whether the whole text is parsed.
  continue(ms) {
    if (!this.parser || !this.input) return true;
    if (this.treeLen >= this.input.length) return true;
    const deadline = Date.now() + ms;
    try {
      this.work ??= this.parser.startParse(this.input, this.fragments);
      while (Date.now() <= deadline) {
        const done = this.work.advance();
        if (done) {
          this.finish(done, this.input.length, false);
          return true;
        }
      }
    } catch (e) {
      console.warn(`myazin-files editor: parse failed: ${e?.message ?? e}`);
      this.parser = null;
      this.work = null;
      return true;
    }
    return false;
  }

  finish(tree, length, partial) {
    this.tree = tree;
    this.treeLen = length;
    this.fragments = TreeFragment.addTree(tree, this.fragments, partial);
    this.work = null;
    this.colored = null;
    return true;
  }

  // Coloured runs for lines first..last of `doc`: an array per line of { from, to, kind },
  // columns within the line. Kept until the text or the tree changes.
  lineRuns(doc, first, last) {
    const key = `${first}:${last}`;
    if (this.colored?.key === key && this.colored.tree === this.tree) return this.colored.runs;
    const runs = [];
    for (let i = first; i <= last; i++) runs.push([]);
    if (this.parser && this.tree !== Tree.empty) {
      const from = doc.lineStart(first);
      const to = doc.lineEnd(last);
      let line = first;
      highlightTree(
        this.tree,
        HIGHLIGHT,
        (start, end, classes) => {
          const kind = classes.split(" ").pop();
          while (line < last && doc.lineStart(line + 1) <= start) line++;
          let at = start;
          let l = line;
          while (at < end && l <= last) {
            const lineStart = doc.lineStart(l);
            const lineEnd = doc.lineEnd(l);
            const stop = Math.min(end, lineEnd);
            if (stop > at) runs[l - first].push({ from: at - lineStart, to: stop - lineStart, kind });
            if (end <= lineEnd) break;
            l++;
            at = doc.lineStart(l);
          }
        },
        from,
        to,
      );
    }
    if (this.fences) {
      const { lexed } = this.markdown(doc);
      for (let i = first; i <= last; i++) {
        if (lexed.has(i)) runs[i - first] = lexed.get(i);
        else
          for (const m of mentionsIn(this.tree, doc, i)) {
            runs[i - first] = runs[i - first].filter((r) => r.to <= m.from || r.from >= m.to);
            runs[i - first].push({ from: m.from, to: m.to, kind: "link" });
            runs[i - first].sort((a, b) => a.from - b.from);
          }
      }
    }
    this.colored = { key, tree: this.tree, runs };
    return runs;
  }

  // Live markdown: what to hide or replace on each line, as layout.js wants it. A Map from
  // line to marks sorted by column.
  markdownMarks(doc) {
    return this.markdown(doc).marks;
  }

  // The address of the markdown link or autolink at `pos`, or null.
  linkAt(doc, pos) {
    if (!this.parser || this.tree === Tree.empty) return null;
    if (this.fences) {
      const line = doc.lineAt(pos);
      const col = pos - doc.lineStart(line);
      const hit = mentionsIn(this.tree, doc, line).find((m) => col >= m.from && col <= m.to);
      if (hit) return hit.path;
    }
    for (let node = this.tree.resolveInner(pos, 1); node; node = node.parent) {
      // `[[Note#Heading|shown]]`: `wiki:Note#Heading`, for views/viewer.js to find the note.
      if (node.name === "WikiLink") {
        const m = /^!?\[\[([^|\]]+)/.exec(doc.slice(node.from, node.to));
        return m ? `wiki:${m[1].trim()}` : null;
      }
      // A footnote and its note lead to each other.
      if (node.name === "FootnoteRef") return `footnote:${doc.slice(node.from + 2, node.to - 1)}`;
      if (node.name === "FootnoteLabel") return `footnote-back:${doc.slice(node.from + 2, node.to - 2)}`;
      // A bare address, or one in <>.
      if (node.name === "URL" && node.parent?.name !== "Link" && node.parent?.name !== "Image") return doc.slice(node.from, node.to);
      if (node.name === "Autolink") {
        const url = node.getChild("URL");
        return url ? doc.slice(url.from, url.to) : null;
      }
      if (node.name === "Link") {
        const url = node.getChild("URL");
        return url ? doc.slice(url.from, url.to) : null;
      }
      if (node.name === "Paragraph" || node.name === "Document") return null;
    }
    return null;
  }

  // Where a footnote's note is (`back`: where it's first cited), or -1.
  footnoteAt(doc, label, back = false) {
    if (!this.parser || this.tree === Tree.empty) return -1;
    let found = -1;
    this.tree.iterate({
      enter: (node) => {
        if (found >= 0) return false;
        if (!back && node.name === "FootnoteLabel" && doc.slice(node.from + 2, node.to - 2) === label) found = node.from;
        if (back && node.name === "FootnoteRef" && doc.slice(node.from + 2, node.to - 1) === label) found = node.from;
      },
    });
    return found;
  }

  // Live markdown, worked out once per text and tree:
  //   marks: Map line -> [{ from, to, text, kind }], columns in the line
  //   info:  Map line -> { heading: 1..6, code: true, fence: true, done: true, table: true,
  //          quote: true, task: { from, to, done }, images: [{ alt, src }], join: last line,
  //          front: true (the YAML at the top), bare: true (only HTML tags, nothing to show),
  //          callout: { color, icon, head, end } }
  //   lexed: Map line -> runs for fences in languages Lezer lacks
  markdown(doc) {
    if (this.marked?.tree === this.tree && this.marked.doc === doc && this.marked.length === doc.length) return this.marked;
    const marks = new Map();
    const info = new Map();
    const lexed = new Map();
    const about = (line) => {
      if (!info.has(line)) info.set(line, {});
      return info.get(line);
    };
    const add = (from, to, text = "", kind = "meta", extra = {}) => {
      if (to <= from) return;
      // A part that crosses lines is cut at each line end.
      for (let at = from; at < to; ) {
        const line = doc.lineAt(at);
        const start = doc.lineStart(line);
        const end = Math.min(to, doc.lineEnd(line));
        if (end > at) {
          if (!marks.has(line)) marks.set(line, []);
          marks.get(line).push({ from: at - start, to: end - start, text: at === from ? text : "", kind, ...extra });
        }
        at = doc.lineEnd(line) + 1;
      }
    };
    const eachLine = (from, to, fn) => {
      for (let line = doc.lineAt(from), last = doc.lineAt(to); line <= last; line++) fn(about(line), line);
    };
    // Blockquotes that are callouts, by where they start: their `>` hides.
    const callouts = new Set();
    // HTML lines whose tags aren't looked at yet: line -> [from, to, comment].
    const htmlLater = new Map();
    // HTML's tags hide, a <summary> shows as ▸; a line of nothing but tags is bare.
    // One pass per line, from `<` to `<`: a transcript of a thousand long HTML lines has to
    // stay cheap, and QuickJS's regular expressions try every position.
    const htmlLine = (n, from, to, comment) => {
      const start = doc.lineStart(n);
      const base = Math.max(from, start);
      const text = doc.slice(base, Math.min(to, doc.lineEnd(n)));
      if (comment) {
        add(base, base + text.length);
        about(n).bare = true;
        return;
      }
      if (/<img\b/i.test(text)) return;
      let seen = 0;
      let words = false;
      for (let at = text.indexOf("<"); at >= 0; at = text.indexOf("<", at + 1)) {
        let end;
        if (text.startsWith("<!--", at)) {
          const close = text.indexOf("-->", at + 4);
          end = close < 0 ? text.length : close + 3;
        } else {
          const c = text.charCodeAt(at + 1) === 47 ? text.charCodeAt(at + 2) : text.charCodeAt(at + 1);
          if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) continue;
          const close = text.indexOf(">", at);
          if (close < 0) break;
          end = close + 1;
        }
        if (!words && /\S/.test(text.slice(seen, at))) words = true;
        // Pushed straight on the line: `add` would look the line up again for each tag.
        if (!marks.has(n)) marks.set(n, []);
        marks.get(n).push({ from: base - start + at, to: base - start + end, text: /^<summary\b/i.test(text.slice(at, at + 9)) ? "▸ " : "", kind: "meta" });
        seen = end;
        at = end - 1;
      }
      if (!words && !/\S/.test(text.slice(seen))) about(n).bare = true;
    };
    const enter = (node) => {
          const name = node.name;
          const parent = node.node.parent?.name ?? "";
          // A paragraph over several lines reads as one in the preview: `join` on its first
          // line is its last. A hard break ends a run; a quote's lines keep their bars.
          if (name === "Paragraph" && parent !== "Blockquote") {
            const first = doc.lineAt(node.from);
            const last = doc.lineAt(node.to);
            if (last > first) {
              let head = first;
              for (const brk of node.node.getChildren("HardBreak")) {
                const at = doc.lineAt(brk.from);
                if (at > head) about(head).join = at;
                head = at + 1;
              }
              if (last > head) about(head).join = last;
            }
          }
          const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
          if (heading) about(doc.lineAt(node.from)).heading = Number(heading[2]);
          if (name === "HeaderMark" && /^ATXHeading/.test(parent)) {
            // `# ` before a heading, ` #` after it.
            const text = doc.slice(node.from, Math.min(doc.length, node.to + 1));
            if (text.endsWith(" ")) add(node.from, node.to + 1);
            else {
              let from = node.from;
              while (from > 0 && doc.charAt(from - 1) === " ") from--;
              add(from, node.to);
            }
          } else if (name === "HeaderMark" && /^SetextHeading/.test(parent)) add(node.from, node.to);
          else if (name === "EmphasisMark" || name === "StrikethroughMark" || (name === "CodeMark" && parent === "InlineCode")) add(node.from, node.to);
          else if (name === "FencedCode" || name === "CodeBlock") {
            eachLine(node.from, node.to, (line) => (line.code = true));
            if (name === "FencedCode") {
              about(doc.lineAt(node.from)).fence = true;
              about(doc.lineAt(node.to)).fence = true;
            }
            if (name === "FencedCode") lexFence(doc, node.node, lexed);
            // A closed ```mermaid block: its source, for views/live.js to draw as a picture.
            const word = name === "FencedCode" ? fenceWord(doc, node.node) : "";
            const first = doc.lineAt(node.from);
            const last = doc.lineAt(node.to);
            if (word === "mermaid" && last > first && /^\s*(```|~~~)/.test(doc.line(last)))
              about(first).mermaid = { last, source: doc.slice(doc.lineStart(first + 1), doc.lineStart(last)) };
          } else if (name === "CodeMark" && parent === "FencedCode") add(node.from, node.to);
          else if (name === "Link" || name === "Image") {
            // `[` or `![` goes, and from `]` to the end: the address, the title, a label.
            const parts = node.node.getChildren("LinkMark");
            if (parts.length >= 2) {
              add(parts[0].from, parts[0].to);
              add(parts[1].from, node.to);
            }
            if (name === "Image" && parts.length >= 2) {
              const url = node.node.getChild("URL");
              const line = about(doc.lineAt(node.from));
              (line.images ??= []).push({ alt: doc.slice(parts[0].to, parts[1].from), src: url ? doc.slice(url.from, url.to) : "" });
            }
          } else if (name === "LinkMark" && parent === "Autolink") add(node.from, node.to);
          else if (name === "ListMark") {
            const mark = doc.slice(node.from, node.to);
            // A task's bullet goes: the box stands for it.
            if (node.node.nextSibling?.name === "Task") add(node.from, Math.min(node.to + 1, doc.lineEnd(doc.lineAt(node.from))));
            else if (mark === "-" || mark === "*" || mark === "+") add(node.from, node.to, "•");
          } else if (name === "TaskMarker") {
            const done = /x/i.test(doc.slice(node.from, node.to));
            const line = about(doc.lineAt(node.from));
            if (done) line.done = true;
            // Where `[ ]` is in the text, for a click to tick it.
            line.task = { from: node.from, to: node.to, done };
            add(node.from, node.to, "  ", "task", { done });
          } else if (name === "QuoteMark") {
            about(doc.lineAt(node.from)).quote = true;
            // A callout's own `> ` goes: its background marks it.
            let quote = node.node.parent;
            while (quote && quote.name !== "Blockquote") quote = quote.parent;
            if (callouts.has(quote?.from)) add(node.from, doc.charAt(node.to) === " " ? node.to + 1 : node.to);
            else add(node.from, node.to, "│", "quote");
          } else if (name === "Blockquote") {
            // `> [!note] Title`, Obsidian's callout: a tinted block, an icon and the title.
            const first = doc.lineAt(node.from);
            const m = doc.lineStart(first) === node.from || /^[ \t]*$/.test(doc.slice(doc.lineStart(first), node.from)) ? CALLOUT.exec(doc.line(first)) : null;
            if (m && !about(first).callout) {
              const [kind, color, icon] = CALLOUTS[m[1].toLowerCase()] ?? CALLOUTS.note;
              callouts.add(node.from);
              eachLine(node.from, node.to, (line) => (line.callout = { color, of: first }));
              about(first).callout = { color, icon, head: true, fold: m[2], last: doc.lineAt(node.to) };
              about(doc.lineAt(node.to)).callout.end = true;
              const start = doc.lineStart(first);
              const text = doc.line(first);
              const at = text.indexOf("[!");
              let to = text.indexOf("]", at) + 1 + m[2].length;
              while (text[to] === " " || text[to] === "\t") to++;
              // Two cells for the icon, then the title, or the kind's name when it has none.
              add(start + at, start + to, m[3] ? "  " : `  ${kind[0].toUpperCase()}${kind.slice(1)}`, "callout");
            }
          }
          else if (name === "HorizontalRule") add(node.from, node.to, "─", "meta", { rule: true });
          else if (name === "Frontmatter") {
            // The YAML at the top: a block like code, its `---` lines quiet.
            eachLine(node.from, node.to, (line) => {
              line.code = true;
              line.front = true;
            });
            about(doc.lineAt(node.from)).fence = true;
            about(doc.lineAt(node.to)).fence = true;
          } else if (name === "FrontmatterMark") add(node.from, node.to);
          else if (name === "WikiMark" || name === "WikiTarget") add(node.from, node.to);
          else if (name === "FootnoteRef") add(node.from, node.to, footnoteMark(doc.slice(node.from + 2, node.to - 1)), "link");
          else if (name === "FootnoteDef") {
            // A note over several lines reads as one, its runs joined as a paragraph's are.
            const first = doc.lineAt(node.from);
            const last = doc.lineAt(node.to);
            let head = first;
            for (let n = first + 1; n <= last + 1; n++) {
              if (n <= last && doc.line(n).trim()) {
                if (n > head && !doc.line(n - 1).trim()) head = n;
                const indent = /^[ \t]*/.exec(doc.line(n))[0].length;
                if (n === head) add(doc.lineStart(n), doc.lineStart(n) + indent);
                continue;
              }
              if (n - 1 > head) about(head).join = n - 1;
              head = n + 1;
            }
          } else if (name === "FootnoteLabel") add(node.from, node.to, footnoteMark(doc.slice(node.from + 2, node.to - 2)), "link");
          else if (name === "HTMLBlock" || name === "CommentBlock") {
            // Each line's tags are found when the line is asked for (see `ready`).
            for (let n = doc.lineAt(node.from), last = doc.lineAt(node.to); n <= last; n++) htmlLater.set(n, [node.from, node.to, name === "CommentBlock"]);
            return false;
          } else if ((name === "HTMLTag" || name === "Comment") && !about(doc.lineAt(node.from)).code) {
            const tag = doc.slice(node.from, node.to);
            if (!/^<img\b/i.test(tag) && (name === "Comment" ? tag.startsWith("<!--") : true)) add(node.from, node.to);
          }
          else if (name === "Escape") add(node.from, node.from + 1);
          else if (name === "Table") {
            this.tableMarks(doc, node.from, node.to, add);
            eachLine(node.from, node.to, (line) => (line.table = true));
            return false;
          }
    };
    // Sorted, and a mark inside another goes: `[!note]` is a callout's, not a link's.
    const tidy = (line) => {
      const list = marks.get(line);
      if (!list || list.length < 2) return;
      list.sort((a, b) => a.from - b.from || b.to - a.to);
      marks.set(line, list.filter((m, i) => !list.slice(0, i).some((o) => m.from < o.to && m.to > o.from)));
    };
    // The top-level blocks, each worked out when a line of it is first asked for: QuickJS can't
    // walk a long file's whole tree in one frame, and a frame needs only what's on screen.
    const blocks = [];
    if (this.parser && this.tree !== Tree.empty)
      for (let node = this.tree.topNode.firstChild; node; node = node.nextSibling) {
        const first = doc.lineAt(node.from);
        let last = doc.lineAt(node.to);
        if (last > first && doc.lineStart(last) === node.to) last--;
        blocks.push({ node, first, last, done: false });
      }
    const work = (block) => {
      block.done = true;
      const cursor = block.node.cursor();
      let depth = 0;
      for (;;) {
        if (enter(cursor) !== false && cursor.firstChild()) {
          depth++;
          continue;
        }
        while (depth > 0 && !cursor.nextSibling()) {
          cursor.parent();
          depth--;
        }
        if (depth === 0) break;
      }
      for (let line = block.first; line <= block.last; line++) if (!htmlLater.has(line)) tidy(line);
    };
    // The block holding `line`, worked out if it isn't yet.
    const ready = (line) => {
      for (let lo = 0, hi = blocks.length - 1; lo <= hi; ) {
        const mid = (lo + hi) >> 1;
        const block = blocks[mid];
        if (line < block.first) hi = mid - 1;
        else if (line > block.last) lo = mid + 1;
        else {
          if (!block.done) work(block);
          break;
        }
      }
      const html = htmlLater.get(line);
      if (html) {
        htmlLater.delete(line);
        htmlLine(line, ...html);
        tidy(line);
      }
    };
    const lazy = (map) => ({
      get: (line) => (ready(line), map.get(line)),
      has: (line) => (ready(line), map.has(line)),
    });
    this.marked = { tree: this.tree, doc, length: doc.length, marks: lazy(marks), info: lazy(info), lexed: lazy(lexed), blocks };
    return this.marked;
  }

  // A table as a grid: pipes become lines, the cells of a column pad to its widest, and the
  // row of dashes becomes a rule.
  tableMarks(doc, from, to, add) {
    const rows = [];
    for (let line = doc.lineAt(from), last = doc.lineAt(to); line <= last; line++) {
      const text = doc.line(line);
      const pipes = [];
      for (let i = 0; i < text.length; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "|") pipes.push(i);
      }
      // Cells between pipes, and before the first or after the last when the row has text there.
      const bounds = [...pipes];
      const edges = [-1, ...pipes, text.length];
      const cells = [];
      for (let j = 0; j + 1 < edges.length; j++) {
        const a = edges[j] + 1;
        const b = edges[j + 1];
        if ((j === 0 && b === 0) || (j === edges.length - 2 && a === text.length)) continue;
        const lead = /^\s*/.exec(text.slice(a, b))[0].length;
        const trail = /\s*$/.exec(text.slice(a + lead, b))[0].length;
        // Markup inside the cell hides as it does outside a table, and the column is as wide
        // as what shows: `code`'s backticks, a link's brackets and address.
        const hidden = [];
        const body = text.slice(a + lead, b - trail);
        for (const m of body.matchAll(/(`+)([^`]+?)\1|\[([^\]]*)\]\([^)]*\)/g)) {
          const at = a + lead + m.index;
          if (m[1]) {
            hidden.push([at, at + m[1].length]);
            hidden.push([at + m[0].length - m[1].length, at + m[0].length]);
          } else {
            hidden.push([at, at + 1]);
            hidden.push([at + 1 + m[3].length, at + m[0].length]);
          }
        }
        const gone = hidden.reduce((n, [x, y]) => n + y - x, 0);
        cells.push({ a, b, lead, trail, hidden, len: Math.max(0, b - a - lead - trail - gone) });
      }
      const rule = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(text);
      rows.push({ line, start: doc.lineStart(line), text, pipes: bounds, cells, rule });
    }
    const widths = [];
    for (const row of rows) if (!row.rule) row.cells.forEach((c, j) => (widths[j] = Math.max(widths[j] ?? 0, c.len)));
    for (const row of rows) {
      const at = row.start;
      if (row.rule) {
        row.cells.forEach((c, j) => add(at + c.a, at + c.b, "─".repeat((widths[j] ?? c.len) + 2), "trule"));
        row.pipes.forEach((p, k) => add(at + p, at + p + 1, k === 0 && p === 0 ? "├" : k === row.pipes.length - 1 && p === row.text.length - 1 ? "┤" : "┼", "tpipe"));
        continue;
      }
      // Pipes, with any padding a cell lacks of its own put before the next pipe.
      const before = new Map();
      row.cells.forEach((c, j) => {
        for (const [x, y] of c.hidden) add(at + x, at + y);
        const pad = (widths[j] ?? c.len) - c.len + 1;
        if (c.lead) add(at + c.a, at + c.a + c.lead, " ", null);
        else before.set(c.a - 1, (before.get(c.a - 1) ?? "") + "\u0001");
        if (c.trail) add(at + c.b - c.trail, at + c.b, " ".repeat(pad), null);
        else before.set(c.b, " ".repeat(pad) + (before.get(c.b) ?? ""));
      });
      for (const p of row.pipes) {
        const extra = before.get(p) ?? "";
        const pre = extra.replace(/\u0001/g, "");
        const post = extra.includes("\u0001") ? " " : "";
        add(at + p, at + p + 1, pre + "│" + post, "tpipe");
      }
    }
  }

  // Whether `pos` is inside a string or comment, so a bracket there doesn't count.
  inText(pos) {
    if (!this.parser || this.tree === Tree.empty) return false;
    for (let node = this.tree.resolveInner(pos, 1); node; node = node.parent)
      if (/String|Comment|Regex|Template|Char/.test(node.name)) return true;
    return false;
  }
}
