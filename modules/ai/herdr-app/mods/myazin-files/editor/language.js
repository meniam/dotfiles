// language.js: colours for the editor from Lezer's parsers (vendor/lezer.js, built by
// modules/ai/herdr-app/build/lezer). A file's parser is picked by its name; the tree is
// parsed as far as the screen needs at once and the rest of the way in small steps, and an
// edit reparses only around itself.
import { Tree, TreeFragment, grammars, highlightTree, parseMixed, tagHighlighter, tags as t } from "../vendor/lezer.js";
import { fenceLanguage, tokenizeLine } from "../syntax.js";
import { visualCol } from "./doc.js";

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
//   Highlight     `==text==`, with a colour after the opening mark: `==🔴text==` (Help's markup)
//   ObsidianComment `%%text%%` in a paragraph, or over lines: hidden in the preview
const HIGHLIGHT_EMOJI = { "🔴": "red", "🟠": "orange", "🟡": "yellow", "🟢": "green", "🔵": "blue", "🟣": "purple" };
// A comment that starts a block and doesn't end on its line is looked for this many lines on.
const COMMENT_REACH = 400;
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
    { name: "Highlight" },
    { name: "HighlightMark", style: t.processingInstruction },
    { name: "ObsidianComment", style: t.comment },
    { name: "ObsidianCommentBlock", block: true, style: t.comment },
  ],
  parseBlock: [
    {
      name: "ObsidianCommentBlock",
      before: "LinkReference",
      parse(cx, line) {
        // Only at the top of the document: inside a quote or a list the text has prefixes.
        if (line.depth > 0 || line.indent > 3) return false;
        const at = line.text.indexOf("%%");
        if (at < 0 || line.text.slice(0, at).trim()) return false;
        // Closed on its own line: the paragraph's inline comment takes it.
        if (line.text.indexOf("%%", at + 2) >= 0) return false;
        // The closing mark is looked for in the text ahead, not line by line: a refused
        // block must not have moved the parser. Never to the end of a long file.
        const from = cx.lineStart + at;
        const ahead = cx.input.read(from + 2, Math.min(cx.input.length, from + 2 + COMMENT_REACH * 80));
        const close = ahead.indexOf("%%");
        if (close < 0) return false;
        const end = from + 2 + close + 2;
        // Text after the closing mark on its line goes on as a paragraph: not a block then.
        const rest = /^[^\n]*/.exec(ahead.slice(close + 2))[0];
        if (rest.trim()) return false;
        while (cx.lineStart < end && cx.nextLine());
        cx.addElement(cx.elt("ObsidianCommentBlock", from, end));
        return true;
      },
    },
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
        for (const kid of cx.parser.parseInline(line.text.slice(m[0].length), from + m[0].length)) kids.push(kid);
        let end = from + line.text.length;
        // Indented lines after it go on with the note, across a blank line too.
        const indented = (text) => /^( {2,}|\t)\S/.test(text);
        while (cx.nextLine()) {
          if (!line.text.trim()) {
            if (indented(cx.peekLine())) continue;
            break;
          }
          if (!indented(line.text)) break;
          for (const kid of cx.parser.parseInline(line.text, cx.lineStart)) kids.push(kid);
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
      name: "Highlight",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        // `==` then an optional colour emoji, then the text, which doesn't start with a space.
        const body = cx.slice(pos + 2, cx.end);
        const emoji = HIGHLIGHT_EMOJI[body.slice(0, 2)] ? 2 : 0;
        if (!body[emoji] || /\s/.test(body[emoji])) return -1;
        let close = body.indexOf("==", emoji + 1);
        while (close >= 0 && (/\s/.test(body[close - 1]) || body[close + 2] === "=")) close = body.indexOf("==", close + 1);
        if (close < 0) return -1;
        const from = pos + 2 + emoji;
        const kids = [cx.elt("HighlightMark", pos, from)];
        // What is inside is parsed as inline markdown of its own: bold, links and the like.
        for (const kid of cx.parser.parseInline(body.slice(emoji, close), from)) kids.push(kid);
        const end = pos + 2 + close + 2;
        kids.push(cx.elt("HighlightMark", end - 2, end));
        return cx.addElement(cx.elt("Highlight", pos, end, kids));
      },
    },
    {
      name: "ObsidianComment",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== 37 || cx.char(pos + 1) !== 37) return -1;
        const close = cx.slice(pos + 2, cx.end).indexOf("%%");
        if (close < 0) return -1;
        return cx.addElement(cx.elt("ObsidianComment", pos, pos + 2 + close + 2));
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

// A list or quote longer than this many lines is worked out item by item (Syntax.markdown).
const BIG_BLOCK_LINES = 200;
// A long paragraph's lines are worked out this many at a time.
const CHUNK_LINES = 100;
// Code mode colours a line longer than LONG_LINE only around the screen, in WINDOW steps so
// a small scroll keeps the cached colours.
const LONG_LINE = 4000;
// A parse step longer than this marks the text as heavy (Syntax.step).
const HEAVY_STEP_MS = 40;
const WINDOW = 1024;
const CONTAINERS = new Set(["Blockquote", "BulletList", "OrderedList", "ListItem"]);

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
  plain: ["plain", "gray", null],
};
// A callout's first line from its own `>`: `> [!kind|params]-+ title`. `|outline`, `|no-title`
// and `|plain` are the Help markup's parameters; Obsidian itself ignores what follows the kind.
// A task's status after its list mark: [whitespace, status].
const TASK_STATUS = /^([ \t]+)\[([/>?!-])\](?=[ \t]|$)/;
const CALLOUT = /^>[ \t]*\[!([A-Za-z-]+)((?:\|[^\]\n]*)?)\]([+-]?)[ \t]*(.*)$/;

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

// The line columns where screen columns `from` and `to` fall on a tabbed line, `to` rounded up.
function lineColumns(text, from, to, tab) {
  let v = 0;
  let a = -1;
  for (let i = 0; i < text.length; i++) {
    if (a < 0 && v >= from) a = i;
    if (v >= to) return [Math.max(0, a), i];
    v = text.charCodeAt(i) === 9 ? v + tab - (v % tab) : v + 1;
  }
  return [a < 0 ? text.length : a, text.length];
}

// `memo` keeps each line's result by language, state and text: markdown() starts over on
// every edit and new tree, and lexing a 5000-line block again took 200 ms each time.
const MEMO_LINES = 50000;

function lexFence(doc, node, lexed, memo) {
  const word = fenceWord(doc, node);
  if (!word || parserFor(fenceName(word))) return;
  const language = fenceLanguage(word);
  const first = doc.lineAt(node.from) + 1;
  let last = doc.lineAt(node.to);
  if (/^\s*(```|~~~)/.test(doc.line(last)) && last >= first) last--;
  let state = null;
  if (memo.size > MEMO_LINES) memo.clear();
  for (let line = first; line <= last; line++) {
    const text = doc.line(line);
    const key = `${language}\0${state ? JSON.stringify(state) : ""}\0${text}`;
    let known = memo.get(key);
    if (!known) {
      const result = tokenizeLine(text, language, state);
      const runs = [];
      let at = 0;
      for (const run of result.runs) {
        if (run.kind) runs.push({ from: at, to: at + run.text.length, kind: run.kind });
        at += run.text.length;
      }
      memo.set(key, (known = { runs, state: result.state }));
    }
    state = known.state;
    lexed.set(line, known.runs);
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
  // Flow and modules (VS Code's purple) apart from declarations and operators (blue).
  { tag: [t.controlKeyword, t.moduleKeyword], class: "control" },
  { tag: [t.keyword, t.definitionKeyword, t.operatorKeyword, t.modifier, t.self], class: "keyword" },
  { tag: [t.string, t.special(t.string), t.docString, t.character, t.attributeValue], class: "string" },
  { tag: [t.regexp], class: "regex" },
  { tag: [t.escape], class: "escape" },
  { tag: [t.color, t.special(t.variableName)], class: "constant" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.quote], class: "comment" },
  { tag: [t.number, t.integer, t.float, t.unit], class: "number" },
  { tag: [t.bool, t.null, t.atom], class: "literal" },
  { tag: [t.constant(t.variableName)], class: "constant" },
  { tag: [t.variableName, t.definition(t.variableName), t.standard(t.variableName)], class: "variable" },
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
    // YAML's keys are blue in VS Code, where JSON's and an object's are light blue.
    this.keysAsTags = parser !== null && parser === made.get("yaml");
  }

  // The text changed: `changes` as core.js reports them, in order.
  edit(changes, input) {
    this.input = input;
    this.work = null;
    // The slowest step belonged to the parse just dropped; `heavy` stays until a whole parse.
    this.slowest = 0;
    this.colored = null;
    this.marked = null;
    if (!changes.length) return;
    this.editedAt = Date.now();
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
        const done = this.step();
        if (done) return this.finish(done, this.input.length, false);
        if (Date.now() > deadline) return false;
      }
      // Far enough: cut the parse here for a tree to draw; the rest comes later.
      this.work.stopAt(Math.max(this.work.parsedPos, upto));
      let tree = null;
      while (!(tree = this.step()));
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
        const done = this.step();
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

  // One step of Lezer's parse. A step can't be cut short: a long table, paragraph or quote is
  // one, and after an edit inside it runs again whole (hundreds of ms in QuickJS). `heavy`
  // says the text has such a block, so the editor stops parsing it while a key is typed
  // and waits for a pause; a whole parse without one clears it.
  step() {
    const start = Date.now();
    const done = this.work.advance();
    const took = Date.now() - start;
    if (took > HEAVY_STEP_MS) this.heavy = true;
    this.slowest = Math.max(this.slowest ?? 0, took);
    return done;
  }

  finish(tree, length, partial) {
    if (!partial) {
      if ((this.slowest ?? 0) <= HEAVY_STEP_MS) this.heavy = false;
      this.slowest = 0;
    }
    this.tree = tree;
    this.treeLen = length;
    this.fragments = TreeFragment.addTree(tree, this.fragments, partial);
    this.work = null;
    this.colored = null;
    return true;
  }

  // Coloured runs for lines first..last of `doc`: an array per line of { from, to, kind },
  // columns within the line. Kept until the text or the tree changes.
  //
  // `cols` ({ from, to, tab }, screen columns, tab width) limits a long line to that window: a
  // minified file is one line of hundreds of KB, and colouring all of it on every key
  // took a quarter of a second. Lines up to LONG_LINE are coloured whole.
  lineRuns(doc, first, last, cols = null) {
    const window = cols && { from: Math.max(0, Math.floor(cols.from / WINDOW) * WINDOW), to: Math.ceil(cols.to / WINDOW) * WINDOW + WINDOW };
    const key = window ? `${first}:${last}:${window.from}:${window.to}` : `${first}:${last}`;
    if (this.colored?.key === key && this.colored.tree === this.tree) return this.colored.runs;
    const runs = [];
    for (let i = first; i <= last; i++) runs.push([]);
    if (this.parser && this.tree !== Tree.empty) {
      // Ranges to colour, in order: runs of short lines whole, long lines by the window.
      const ranges = [];
      let start = null;
      for (let i = first; i <= last; i++) {
        const lineStart = doc.lineStart(i);
        const length = doc.lineEnd(i) - lineStart;
        if (!window || length <= LONG_LINE) {
          if (start === null) start = lineStart;
          continue;
        }
        if (start !== null) ranges.push([start, Math.max(start, lineStart - 1)]);
        start = null;
        // On a tabbed line the window's screen columns become line columns by one walk.
        const text = doc.line(i);
        const [from, to] = text.includes("\t") ? lineColumns(text, window.from, window.to, cols.tab || 1) : [window.from, window.to];
        const a = lineStart + Math.min(length, from);
        const b = lineStart + Math.min(length, to);
        if (b > a) ranges.push([a, b]);
      }
      if (start !== null) ranges.push([start, doc.lineEnd(last)]);
      let line = first;
      const put = (start, end, classes) => {
        const named = classes.split(" ").pop();
        const kind = named === "property" && this.keysAsTags ? "tag" : named;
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
      };
      for (const [from, to] of ranges) highlightTree(this.tree, HIGHLIGHT, put, from, to);
    }
    if (this.fences) {
      // markdown() only when a fenced block is in these lines: in code mode a big file's
      // block index cost 46 ms a keystroke for nothing.
      const inFence = (i) => {
        for (let n = this.tree.resolveInner(doc.lineStart(i), 1); n; n = n.parent) if (n.name === "FencedCode") return true;
        return false;
      };
      let fenced = false;
      for (let i = first; i <= last && !fenced; i++) fenced = inFence(i);
      const lexed = fenced ? this.markdown(doc).lexed : null;
      for (let i = first; i <= last; i++) {
        if (lexed?.has(i)) runs[i - first] = lexed.get(i);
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
    // Blockquotes that are callouts, by where they start, with how many callouts are around them.
    const callouts = new Map();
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
            if (name === "FencedCode") lexFence(doc, node.node, lexed, (this.fenceMemo ??= new Map()));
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
            const lineEnd = doc.lineEnd(doc.lineAt(node.from));
            // Obsidian's other task statuses, `[/]` `[>]` `[?]` `[-]` `[!]`: Lezer reads them as a link.
            const status = node.node.nextSibling?.name === "Task" ? null : TASK_STATUS.exec(doc.slice(node.to, Math.min(lineEnd, node.to + 8)));
            // A task's bullet goes: the box stands for it.
            if (node.node.nextSibling?.name === "Task") add(node.from, Math.min(node.to + 1, lineEnd));
            else if (status) {
              const line = about(doc.lineAt(node.from));
              const boxFrom = node.to + status[1].length;
              line.task = { from: boxFrom, to: boxFrom + 3, done: false, status: status[2] };
              if (status[2] === "-") line.done = true;
              add(node.from, boxFrom + 3, "  ", "task", { status: status[2] });
            } else if (mark === "-" || mark === "*" || mark === "+") add(node.from, node.to, "•");
          } else if (name === "TaskMarker") {
            const done = /x/i.test(doc.slice(node.from, node.to));
            const line = about(doc.lineAt(node.from));
            if (done) line.done = true;
            // Where `[ ]` is in the text, for a click to tick it.
            line.task = { from: node.from, to: node.to, done };
            add(node.from, node.to, "  ", "task", { done });
          } else if (name === "QuoteMark") {
            about(doc.lineAt(node.from)).quote = true;
            // The k-th `>` of a line is the k-th quote around it, outermost first; Lezer hangs
            // the marks of a nested quote's lines on one node, so the count decides, not the parent.
            const chain = [];
            for (let q = node.node.parent; q; q = q.parent) if (q.name === "Blockquote") chain.unshift(q);
            let k = 0;
            for (let c = doc.lineStart(doc.lineAt(node.from)); c < node.from; c++) if (doc.charAt(c) === ">") k++;
            const owner = chain[Math.min(k, chain.length - 1)];
            const level = owner ? callouts.get(owner.from) : undefined;
            // A callout's own `> ` goes (a nested one's leaves two cells of step): its box marks it.
            if (level !== undefined) add(node.from, doc.charAt(node.to) === " " ? node.to + 1 : node.to, level > 0 ? "  " : "");
            else add(node.from, node.to, "│", "quote");
          } else if (name === "Blockquote") {
            // `> [!note] Title`, Obsidian's callout: a tinted block, an icon and the title. A
            // quote inside a quote or callout can be one too.
            const first = doc.lineAt(node.from);
            const lineFrom = doc.lineStart(first);
            const head = doc.slice(node.from, doc.lineEnd(first));
            const m = /^[ \t>]*$/.test(doc.slice(lineFrom, node.from)) ? CALLOUT.exec(head) : null;
            if (m && !callouts.has(node.from)) {
              const params = m[2].toLowerCase().split(/[|\s]+/).filter(Boolean);
              const [kind, color, icon] = CALLOUTS[m[1].toLowerCase()] ?? CALLOUTS.note;
              const plain = kind === "plain" || params.includes("plain");
              const variant = plain ? "plain" : params.includes("outline") ? "outline" : "fill";
              // `plain` has neither icon nor title; `no-title` keeps the icon and the text beside it.
              const noTitle = plain || params.includes("no-title");
              const last = doc.lineAt(node.to);
              // The callouts around this one, as far as they are callouts: its step.
              let level = 0;
              for (let q = node.node.parent; q; q = q.parent) if (q.name === "Blockquote" && callouts.has(q.from)) level++;
              callouts.set(node.from, level);
              // A header with nothing on it but `[!plain]` takes no room: the box starts a line down.
              const empty = plain && !m[4].trim() && !m[3];
              // The cells its content starts after, the same on every line of the box: a quote's
              // bar and its space, a callout inside another one steps in by two.
              let lead = level > 0 ? 2 : 0;
              for (let q = node.node.parent; q; q = q.parent) if (q.name === "Blockquote") lead += callouts.has(q.from) ? (callouts.get(q.from) > 0 ? 2 : 0) : 2;
              const entry = { color: kind === "plain" ? null : color, variant, level, of: first, lead };
              eachLine(node.from, node.to, (line, n) => {
                line.callout = { color: entry.color, of: first };
                (line.callouts ??= []).push({ ...entry, top: n === (empty ? first + 1 : first), end: n === last, lastLine: last });
              });
              about(first).callout = {
                color: entry.color,
                icon: plain ? null : icon,
                head: true,
                fold: m[3],
                last,
                ...(variant === "fill" ? {} : { variant }),
                ...(noTitle ? { noTitle: true } : {}),
              };
              about(last).callout.end = true;
              if (empty) about(first).bare = true;
              const text = doc.line(first);
              const at = head.indexOf("[!") + (node.from - lineFrom);
              let to = text.indexOf("]", at) + 1 + m[3].length;
              while (text[to] === " " || text[to] === "\t") to++;
              // Two cells for the icon, then the title, or the kind's name when it has none.
              const shown = plain ? "" : noTitle || m[4] ? "  " : `  ${kind[0].toUpperCase()}${kind.slice(1)}`;
              add(doc.lineStart(first) + at, doc.lineStart(first) + to, shown, "callout");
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
          else if (name === "Highlight") {
            // `==text==`: the marks hide, the text between them takes a background (views/live.js).
            const [open, close] = node.node.getChildren("HighlightMark");
            if (open && close) {
              const color = HIGHLIGHT_EMOJI[doc.slice(open.from + 2, open.to)] ?? "pink";
              for (let at = open.to; at < close.from; ) {
                const line = doc.lineAt(at);
                const start = doc.lineStart(line);
                const end = Math.min(close.from, doc.lineEnd(line));
                if (end > at) (about(line).hl ??= []).push({ from: at - start, to: end - start, color });
                at = doc.lineEnd(line) + 1;
              }
            }
          } else if (name === "HighlightMark") add(node.from, node.to);
          else if (name === "ObsidianComment" || name === "ObsidianCommentBlock") {
            // `%%note%%` is the author's: it hides, and a line with nothing else takes no room.
            add(node.from, node.to);
            for (let n = doc.lineAt(node.from), last = doc.lineAt(node.to); n <= last; n++) {
              const start = doc.lineStart(n);
              const line = about(n);
              (line.comments ??= []).push([Math.max(node.from, start) - start, Math.min(node.to, doc.lineEnd(n)) - start]);
              // What's left of the line once every comment on it is cut out; nothing: no room.
              let rest = "";
              let at = 0;
              const text = doc.line(n);
              for (const [a, b] of [...line.comments].sort((x, y) => x[0] - y[0])) {
                rest += text.slice(at, a);
                at = Math.max(at, b);
              }
              if (!(rest + text.slice(at)).trim()) line.bare = true;
            }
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
      // Sorted by start, a mark overlaps an earlier one exactly when it starts before the
      // furthest end so far: one pass, not a comparison with every earlier mark.
      let end = -Infinity;
      marks.set(
        line,
        list.filter((m) => {
          const keep = m.from >= end;
          if (m.to > end) end = m.to;
          return keep;
        }),
      );
    };
    // The top-level blocks, each worked out when a line of it is first asked for: QuickJS can't
    // walk a long file's whole tree in one frame, and a frame needs only what's on screen.
    const blocks = [];
    // Every quote at the top or inside a split container, whole: views/live.js finds folded
    // callouts in these, whatever the blocks below were cut into.
    const quotes = [];
    // A long list or quote is one block at the top; its items are worked out one by one
    // instead, after the container itself (a callout's title, its lines' colour). A long
    // paragraph (a quote's text is one) is cut into runs of lines.
    // A block's lines: from its first to the one it ends on, or the one before when it ends
    // where a line starts.
    const linesOf = (node) => {
      const first = doc.lineAt(node.from);
      let last = doc.lineAt(node.to);
      if (last > first && doc.lineStart(last) === node.to) last--;
      return [first, last];
    };
    // Blocks are found by position: their lines are looked up only when they're worked out,
    // as a file of 15 000 paragraphs spent 22 ms a keystroke on that alone. A small block
    // (by length) can't be a big one by lines, so it needs no lookup either.
    const BIG_CHARS = BIG_BLOCK_LINES * 2;
    const addBlocks = (parent) => {
      for (let node = parent.firstChild; node; node = node.nextSibling) {
        const big = node.to - node.from > BIG_CHARS;
        let first;
        let last;
        if (big || node.name === "Blockquote") [first, last] = linesOf(node);
        if (node.name === "Blockquote") quotes.push({ node, first, last });
        if (!big) {
          blocks.push({ node, from: node.from, to: Math.max(node.to, node.from + 1), done: false });
          continue;
        }
        if (last - first > BIG_BLOCK_LINES && CONTAINERS.has(node.name) && node.firstChild) {
          enter(node.cursor());
          addBlocks(node);
        } else if (last - first > BIG_BLOCK_LINES && node.name === "Paragraph") {
          // The paragraph itself first (its joins), then its children by runs of lines.
          enter(node.cursor());
          for (let at = first; at <= last; at += CHUNK_LINES) {
            const to = Math.min(last, at + CHUNK_LINES - 1);
            blocks.push({ node, first: at, last: to, from: doc.lineStart(at), to: doc.lineEnd(to) + 1, chunk: true, done: false });
          }
        } else if (last - first > BIG_BLOCK_LINES && node.name === "Table") {
          // A long table by runs of rows too; the column widths are measured once for all.
          const grid = {};
          for (let at = first; at <= last; at += CHUNK_LINES) {
            const end = Math.min(last, at + CHUNK_LINES - 1);
            blocks.push({ node, first: at, last: end, from: doc.lineStart(at), to: doc.lineEnd(end) + 1, table: grid, done: false });
          }
        } else blocks.push({ node, first, last, from: node.from, to: Math.max(node.to, node.from + 1), done: false });
      }
    };
    if (this.parser && this.tree !== Tree.empty) addBlocks(this.tree.topNode);
    // One node and everything in it.
    const walk = (cursor) => {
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
    };
    // A long paragraph's children already worked out, by where they start.
    const seenIn = new Map();
    const work = (block) => {
      block.done = true;
      if (block.first === undefined) [block.first, block.last] = linesOf(block.node);
      if (block.table) {
        this.tableMarks(doc, block.node.from, block.node.to, add, block.first, block.last, block.table);
        for (let line = block.first; line <= block.last; line++) about(line).table = true;
      } else if (!block.chunk) walk(block.node.cursor());
      else {
        // The paragraph's children that reach into these lines, each worked out once whichever
        // run asks first: `**bold` on one run's last line and `**` on the next run's first
        // belong to both. Marks it adds to lines of a run done before are sorted again there.
        if (!seenIn.has(block.node)) seenIn.set(block.node, new Set());
        const seen = seenIn.get(block.node);
        const cursor = block.node.cursor();
        if (cursor.childAfter(block.from))
          do {
            if (cursor.from >= block.to + 1) break;
            if (seen.has(cursor.from)) continue;
            seen.add(cursor.from);
            walk(cursor.node.cursor());
            for (let line = doc.lineAt(cursor.from), end = doc.lineAt(cursor.to); line <= end; line++)
              if ((line < block.first || line > block.last) && !htmlLater.has(line)) tidy(line);
          } while (cursor.nextSibling());
      }
      for (let line = block.first; line <= block.last; line++) if (!htmlLater.has(line)) tidy(line);
    };
    // The block holding `line`, worked out if it isn't yet.
    // Blocks come in text order and may share a line (a quote's first `>` and its paragraph):
    // every one holding the line is worked out.
    // A block holds a line when it starts on or before the line's end and ends after its start
    // (`to` is past the end; a block ending where a line starts doesn't hold that line).
    const ready = (line) => {
      const start = doc.lineStart(line);
      const end = doc.lineEnd(line);
      let lo = 0;
      for (let hi = blocks.length; lo < hi; ) {
        const mid = (lo + hi) >> 1;
        if (blocks[mid].to <= start) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < blocks.length && blocks[k].from <= end; k++) if (!blocks[k].done) work(blocks[k]);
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
    this.marked = { tree: this.tree, doc, length: doc.length, marks: lazy(marks), info: lazy(info), lexed: lazy(lexed), blocks, quotes };
    return this.marked;
  }

  // A table as a grid: pipes become lines, the cells of a column pad to its widest, and the
  // row of dashes becomes a rule.
  // A table as a grid: pipes become lines, the cells of a column pad to its widest, and the
  // row of dashes becomes a rule. Only lines first..last get marks (a big table is worked
  // out in runs of lines, see markdown()); the widths come from every row.
  // `grid` keeps the rows and widths between the runs of one table.
  tableMarks(doc, from, to, add, first = doc.lineAt(from), last = doc.lineAt(to), grid = {}) {
    if (!grid.rows) {
      grid.rows = [];
      for (let line = doc.lineAt(from), end = doc.lineAt(to); line <= end; line++) grid.rows.push(this.tableRow(doc.line(line)));
      grid.widths = [];
      for (const row of grid.rows) if (!row.rule) row.cells.forEach((c, j) => (grid.widths[j] = Math.max(grid.widths[j] ?? 0, c.len)));
    }
    const top = doc.lineAt(from);
    for (let line = Math.max(first, top); line <= last && line - top < grid.rows.length; line++)
      this.tableRowMarks(doc, line, grid.rows[line - top], grid.widths, add);
  }

  // One table row's pipes and cells, kept by its text: after an edit only the changed row is
  // looked at again, and a 3000-row table took 180 ms a time.
  tableRow(text) {
    this.tableMemo ??= new Map();
    const known = this.tableMemo.get(text);
    if (known) return known;
    if (this.tableMemo.size > MEMO_LINES) this.tableMemo.clear();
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
    const row = { text, pipes: bounds, cells, rule };
    this.tableMemo.set(text, row);
    return row;
  }

  tableRowMarks(doc, line, row, widths, add) {
    const at = doc.lineStart(line);
    if (row.rule) {
      row.cells.forEach((c, j) => add(at + c.a, at + c.b, "─".repeat((widths[j] ?? c.len) + 2), "trule"));
      row.pipes.forEach((p, k) => add(at + p, at + p + 1, k === 0 && p === 0 ? "├" : k === row.pipes.length - 1 && p === row.text.length - 1 ? "┤" : "┼", "tpipe"));
      return;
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

  // Whether `pos` is inside a string or comment, so a bracket there doesn't count.
  inText(pos) {
    if (!this.parser || this.tree === Tree.empty) return false;
    for (let node = this.tree.resolveInner(pos, 1); node; node = node.parent)
      if (/String|Comment|Regex|Template|Char/.test(node.name)) return true;
    return false;
  }
}

// ---- comments ----

const LINE = (token) => ({ line: token });
const BLOCK = (open, close) => ({ block: [open, close] });
const COMMENTS = {
  js: LINE("//"), jsx: LINE("//"), ts: LINE("//"), tsx: LINE("//"),
  go: LINE("//"), rust: LINE("//"), php: LINE("//"), scss: LINE("//"), sass: LINE("//"),
  json: LINE("//"),
  css: BLOCK("/*", "*/"),
  html: BLOCK("<!--", "-->"), xml: BLOCK("<!--", "-->"), markdown: BLOCK("<!--", "-->"),
  python: LINE("#"), yaml: LINE("#"),
};
const JSX_COMMENT = BLOCK("{/*", "*/}");
// JSON allows no comments; JSONC and JSON5 take `//` (languageOf reads all three as json).
const JSON_COMMENTS = new Set(["jsonc", "json5"]);
// Files without a parser here, by extension or name.
const OTHER_COMMENTS = {
  sh: "#", bash: "#", zsh: "#", fish: "#", toml: "#", conf: "#", cfg: "#", rb: "#", pl: "#", r: "#",
  dockerfile: "#", makefile: "#", mk: "#", cmake: "#", nix: "#", tf: "#", ps1: "#", gitignore: "#", env: "#",
  sql: "--", lua: "--", hs: "--", elm: "--",
  c: "//", h: "//", cc: "//", cpp: "//", hpp: "//", m: "//", mm: "//", java: "//", kt: "//", kts: "//",
  swift: "//", cs: "//", scala: "//", dart: "//", zig: "//", groovy: "//", gradle: "//", proto: "//",
  vim: '"', ini: ";", lisp: ";", clj: ";", el: ";", tex: "%", erl: "%",
};

// The language a parser's tree top belongs to, by the parsers made so far.
function languageOfTop(type) {
  for (const [name, parser] of made) {
    try {
      if (parser && parser.topNode === type) return name;
    } catch {}
  }
  return null;
}

// How `line` comments: the language there (a script in HTML, a fence in markdown) when the
// tree knows it, else the file's own, else by the file's extension. null for none.
export function commentStyle(syntax, doc, line, language, path = "") {
  const base = path.split("/").pop().toLowerCase();
  const ext = base.includes(".") ? base.split(".").pop() : base;
  if (language === "json") return JSON_COMMENTS.has(ext) ? LINE("//") : null;
  if (syntax?.parser && syntax.tree !== Tree.empty) {
    const text = doc.line(line);
    const pos = doc.lineStart(line) + /^[ \t]*/.exec(text)[0].length;
    const node = syntax.tree.resolveInner(pos, 1);
    if (inJsxChildren(node, pos)) return JSX_COMMENT;
    for (let n = node; n; n = n.parent) {
      if (!n.type.isTop) continue;
      const name = languageOfTop(n.type);
      if (name === "json") return JSON_COMMENTS.has(ext) ? LINE("//") : null;
      if (name && COMMENTS[name]) return COMMENTS[name];
      break;
    }
  }
  if (language && COMMENTS[language]) return COMMENTS[language];
  return OTHER_COMMENTS[ext] ? LINE(OTHER_COMMENTS[ext]) : null;
}

// Whether a line starting at `pos` is markup among a JSX element's children, where `//`
// would show as text and a comment is `{/* … */}`: text, a child element, or a `{…}` that
// opens the line. The element a JSX expression starts with, an attribute and code inside
// `{…}` stay JavaScript.
function inJsxChildren(node, pos) {
  let elements = 0;
  let child = false;
  for (let n = node; n && !n.type.isTop; n = n.parent) {
    if (n.name === "JSXEscape") {
      if (n.from !== pos) return false;
      child = true;
    } else if (n.name === "JSXAttribute" || n.name === "JSXSpreadAttribute") return false;
    else if (n.name === "JSXText") child = true;
    else if (n.name === "JSXElement" || n.name === "JSXFragment") elements++;
    if (elements >= (child ? 1 : 2)) return true;
  }
  return false;
}

// ---- folding ----

const FOLD_PAIRS = { "{": "}", "[": "]", "(": ")" };
const FOLD_NODES = /^(Body|Block|BlockComment|Comment|CommentBlock|TemplateString|String|FencedCode|CodeBlock|Blockquote|BulletList|OrderedList|ListItem|Table|HTMLBlock|Frontmatter|Pair|Item|BlockLiteral|Element)$/;
const HEADING = /^(?:ATX|Setext)Heading(\d)$/;

// The last line of a node, or the one before when it ends where a line starts.
function lastLineOf(doc, node) {
  const line = doc.lineAt(node.to);
  return line > doc.lineAt(node.from) && doc.lineStart(line) === node.to ? line - 1 : line;
}

// The last line a block starting on `line` hides, or -1.
function foldEnd(doc, node, line) {
  const open = doc.charAt(node.from);
  if (FOLD_PAIRS[open] && doc.charAt(node.to - 1) === FOLD_PAIRS[open]) {
    // A closing bracket first on its line stays in sight: `}` under the folded body.
    const close = doc.lineAt(node.to - 1);
    const lead = /^[ \t]*/.exec(doc.line(close))[0].length;
    return doc.lineStart(close) + lead === node.to - 1 ? close - 1 : close;
  }
  const heading = HEADING.exec(node.name);
  if (heading) {
    // A markdown heading folds its section: up to the next heading as high or higher.
    let last = null;
    for (let n = node.node.nextSibling; n; n = n.nextSibling) {
      const h = HEADING.exec(n.name);
      if (h && Number(h[1]) <= Number(heading[1])) break;
      last = n;
    }
    return last ? lastLineOf(doc, last) : -1;
  }
  if (!FOLD_NODES.test(node.name)) return -1;
  const last = lastLineOf(doc, node);
  // An HTML or XML element keeps its closing tag in sight when it starts a line.
  if (node.name === "Element" && /^[ \t]*<\//.test(doc.line(last))) return last - 1;
  return last;
}

// A block that starts on `line` and can fold: { header, last } (the last line it hides), the
// outermost when several start there, or null. Lezer's tree says where blocks are; a file
// without a parser folds by indentation.
export function foldRange(syntax, doc, line, tabSize = 4) {
  if (line < 0 || line >= doc.lineCount) return null;
  if (!syntax?.parser) return indentFold(doc, line, tabSize);
  if (syntax.tree === Tree.empty) return null;
  const start = doc.lineStart(line);
  const end = doc.lineEnd(line);
  let best = -1;
  syntax.tree.iterate({
    from: start,
    to: end,
    enter: (node) => {
      if (node.from < start) return;
      if (node.from > end) return false;
      if (node.to <= end) return false;
      const last = foldEnd(doc, node, line);
      if (last > line && last > best) best = last;
    },
  });
  return best > line ? { header: line, last: best } : null;
}

function indentFold(doc, line, tabSize) {
  const width = (i) => {
    const text = doc.line(i);
    const lead = /^[ \t]*/.exec(text)[0].length;
    return lead === text.length ? -1 : visualCol(text, lead, tabSize);
  };
  const own = width(line);
  if (own < 0) return null;
  let last = line;
  for (let i = line + 1, n = 0; i < doc.lineCount && n < 10000; i++, n++) {
    const w = width(i);
    if (w < 0) continue;
    if (w <= own) break;
    last = i;
  }
  return last > line ? { header: line, last } : null;
}
