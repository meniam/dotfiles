// Stage 4 previews: the CSV parser, the HTML reader, the SVG copy, picture geometry, terminal
// link positions and the per-tab display mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTable } from "../files/kinds.js";
import { TABLE_STEP, TableParse, cellText, columnWidths, delimiterFor, parseDelimited, sniffDelimiter, visibleColumns } from "../files/table.js";
import { HtmlPreview, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, fenced, htmlToMarkdown } from "../files/html.js";
import { MAX_SVG_PIXELS, MAX_SVG_SIDE, SvgSanitize, rootSize, sanitizeSvg } from "../files/svg.js";
import { actualView, clampView, fitView, panBy, rasterSize, zoomAt } from "../files/picture.js";
import { validateLayout } from "../files/tabs.js";
import { load } from "./load.mjs";

// ---- CSV and TSV ----

test("CSV keeps quoted delimiters, doubled quotes, line breaks and CRLF records", () => {
  const parse = parseDelimited('name,note\r\n"Smith, J","said ""hi""\nthen left"\r\nlast,\n', ",");
  assert.deepEqual(parse.rows, [["name", "note"], ["Smith, J", 'said "hi"\nthen left'], ["last", ""]]);
  assert.equal(parse.columns, 2);
  assert.equal(parse.broken, false);
});

test("a byte order mark before a quoted header is not part of it", () => {
  assert.deepEqual(parseDelimited('﻿"id","name"\n1,a', ",").rows, [["id", "name"], ["1", "a"]]);
  assert.equal(sniffDelimiter('﻿"a";"b"\n1;2\n'), ";");
});

test("an unclosed quote takes the rest and marks the table broken", () => {
  const parse = parseDelimited('a,"open\nb,c', ",");
  assert.deepEqual(parse.rows, [["a", "open\nb,c"]]);
  assert.equal(parse.broken, true);
});

test("the delimiter comes from the extension, else from the first lines", () => {
  assert.equal(delimiterFor("/x/a.tsv"), "\t");
  assert.equal(delimiterFor("/x/a.csv"), null);
  assert.ok(isTable("/x/A.CSV") && isTable("/x/a.tsv") && !isTable("/x/a.txt"));
  assert.equal(sniffDelimiter("a;b;c\n1;2;3\n4;5;6"), ";");
  assert.equal(sniffDelimiter("a\tb\n1\t2"), "\t");
  assert.equal(sniffDelimiter('"x,y"|b\n1|2'), "|");
  assert.equal(sniffDelimiter(""), ",");
});

test("a record keeps at most maxColumns cells, and limits cut the table short", () => {
  const wide = parseDelimited(",".repeat(100000), ",", { maxColumns: 50 });
  assert.equal(wide.rows[0].length, 50);
  assert.equal(wide.truncated, true);
  const long = parseDelimited("a\n".repeat(1000), ",", { maxRows: 10 });
  assert.equal(long.rows.length, 10);
  assert.equal(long.truncated, true);
  assert.equal(long.done, true);
});

test("parsing in steps gives the same rows as one pass", () => {
  const text = Array.from({ length: 3000 }, (_, i) => `${i},"q${i}\n",x`).join("\n");
  const stepped = new TableParse(text, ",");
  let steps = 0;
  while (!stepped.step(TABLE_STEP)) steps++;
  assert.ok(steps > 1);
  assert.deepEqual(stepped.rows, parseDelimited(text, ",").rows);
  assert.equal(stepped.rows.length, 3000);
});

test("cells show on one line, widths are bounded, only columns in view are drawn", () => {
  assert.equal(cellText("a\r\nb\tc"), "a ↵ b c");
  assert.ok(cellText("x".repeat(1000)).length < 500);
  const widths = columnWidths([["a", "x".repeat(5000)]], 2, 8);
  assert.equal(widths[0], 48);
  assert.equal(widths[1], 640);
  assert.deepEqual(visibleColumns([100, 100, 100, 100, 100], 40, 250, 400), { from: 2, to: 4 });
  assert.deepEqual(visibleColumns([100, 100], 0, -100, 5000), { from: 0, to: 2 });
});

// ---- HTML ----

test("HTML reads as escaped Markdown: no scripts, styles, frames or outside pictures", () => {
  const { markdown, title } = htmlToMarkdown(`<!doctype html><html><head><title>T &amp; x</title><script>alert(1)</script>
    <style>p{}</style></head><body><h1>Hi <b>there</b></h1><p>1. not a list * star <span>&lt;img src=x&gt;</span></p>
    <iframe src="https://x">inner</iframe><img src="http://evil/x.png" alt="pic"><form><input value="secret"></form></body></html>`);
  assert.equal(title, "T & x");
  assert.match(markdown, /^# Hi \*\*there\*\*/);
  assert.ok(!/alert|secret|inner|evil|p\{\}/.test(markdown));
  assert.ok(markdown.includes("&lt;img src=x"));
  assert.ok(markdown.includes("1\\. not a list \\* star"));
  assert.ok(markdown.includes("\\[image: pic\\]"));
});

test("only web, mail and fragment links stay links", () => {
  const { markdown } = htmlToMarkdown('<a href="https://x.com/a(b)">ok</a> <a href="javascript:alert(1)">js</a> <a href="file:///etc/passwd">f</a> <a href="#top">top</a>');
  assert.ok(markdown.includes("[ok](https://x.com/a\\(b\\))"));
  assert.ok(markdown.includes("[top](#top)"));
  assert.ok(!/javascript|file:/.test(markdown));
});

test("tables are bounded before they're padded, and cells may end at the next one", () => {
  const wide = `<table><tr>${"<td>x".repeat(5000)}${"<tr><td>y".repeat(5000)}</table><p>after</p>`;
  const { markdown } = htmlToMarkdown(wide);
  const lines = markdown.split("\n").filter((l) => l.startsWith("|"));
  assert.ok(lines.length <= MAX_TABLE_ROWS + 1);
  assert.ok(lines.every((l) => l.split(" | ").length <= MAX_TABLE_COLUMNS));
  assert.ok(markdown.includes("table cut short"));
  assert.ok(markdown.endsWith("after"));
  assert.ok(htmlToMarkdown("<table><tr><th>a<th>b|c<tr><td>1<td>2</table>").markdown.includes("| a | b\\|c |"));
});

test("quotes and lists are clamped in depth, code fences outlast backticks", () => {
  const deep = htmlToMarkdown(`${"<blockquote>".repeat(200)}deep${"</blockquote>".repeat(200)}`).markdown;
  assert.ok(deep.startsWith("> ".repeat(8) + "deep"));
  assert.ok(!deep.startsWith("> ".repeat(9)));
  const lists = htmlToMarkdown(`${"<ul><li>".repeat(100)}x`).markdown;
  assert.ok(lists.length < 100);
  assert.equal(fenced("a ```` b", "js"), "`````js\na ```` b\n`````");
  assert.ok(htmlToMarkdown('<pre><code class="language-py">x = "```"\n</code></pre>').markdown.startsWith("````py\n"));
});

test("a page built to make scanning slow stops early; steps resume where they left off", () => {
  const hostile = '<a "'.repeat(200000);
  const preview = new HtmlPreview(hostile);
  let steps = 0;
  while (!preview.step(5) && steps < 10000) steps++;
  assert.ok(preview.result().truncated);
  const page = "<p>paragraph</p>".repeat(3000);
  const stepped = new HtmlPreview(page);
  while (!stepped.step(1));
  assert.equal(stepped.result().markdown, htmlToMarkdown(page).markdown);
  assert.equal(stepped.result().markdown.split("\n\n").length, 3000);
});

// ---- SVG ----

test("the SVG copy keeps the drawing and drops scripts, events and outside references", () => {
  const { svg } = sanitizeSvg(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="10" onload="x()">
    <script>alert(1)</script><foreignObject><div>html</div></foreignObject><set attributeName="href" to="http://e"/>
    <defs><linearGradient id="g"/></defs><image href="http://evil/x.png"/><image href="data:image/png;base64,AAAA"/>
    <use xlink:href="#g"/><a href="https://evil">t</a><rect fill="url(#g)" onclick="y()" width="10" height="10"/></svg>`);
  assert.ok(!/script|alert|foreignObject|onload|onclick|evil|<set/i.test(svg));
  assert.ok(svg.includes('xlink:href="#g"') && svg.includes('fill="url(#g)"') && svg.includes("data:image/png"));
  assert.ok(svg.includes('width="20"') && svg.includes('viewBox="0 0 20 10"'));
});

test("doctypes, xml:base, style sheets, CSS escapes and imports refuse the preview", () => {
  for (const source of [
    '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>',
    '<svg xml:base="http://x/"/>',
    '<?xml-stylesheet href="http://x/s.css"?><svg/>',
    "<svg><style>@import url(x.css);</style></svg>",
    '<svg><rect style="fill:u\\72l(http://x)"/></svg>',
    '<svg><rect fill="url(http://x/a.svg#g)"/></svg>',
    "<svg><style>rect{fill:url(file:///etc/x)}</style></svg>",
    "<p>no svg</p>",
  ])
    assert.ok(sanitizeSvg(source).problem, source);
});

test("bad numeric references don't throw, and the root's pixels are bounded", () => {
  const { svg } = sanitizeSvg("<svg><text>&#99999999; &#x110000; &#0; &amp; &lt;</text></svg>");
  assert.ok(svg.includes("�") && svg.includes("&amp;") && svg.includes("&lt;"));
  const huge = sanitizeSvg('<svg width="100000" height="100000"><rect/></svg>');
  assert.ok(huge.width <= MAX_SVG_SIDE && huge.width * huge.height <= MAX_SVG_PIXELS);
  assert.ok(huge.svg.includes('viewBox="0 0 100000 100000"'));
  assert.deepEqual(rootSize(null, null, "0 0 30 60"), { width: 30, height: 60, viewBox: "0 0 30 60" });
  assert.deepEqual(rootSize("50%", null, null), { width: 300, height: 150, viewBox: "0 0 300 150" });
});

test("a hostile SVG stops on its work budget instead of hanging", () => {
  const job = new SvgSanitize(`<svg>${'<g "'.repeat(100000)}`);
  let steps = 0;
  while (!job.step(5) && steps < 10000) steps++;
  assert.ok(job.result().problem);
});

// ---- pictures ----

test("fit, 1:1, zoom at a point and pan stay inside the box", () => {
  const size = { width: 1000, height: 500 };
  const box = { width: 532, height: 532 };
  const fit = fitView(size, box);
  assert.equal(fit.scale, 0.5);
  assert.equal(fit.x, 16);
  assert.ok(fit.fit);
  const actual = actualView(fit, size, box);
  assert.equal(actual.scale, 1);
  assert.ok(actual.x <= 0 && actual.x >= box.width - size.width);
  const zoomed = zoomAt(actual, 2, { x: 100, y: 100 }, size, box);
  assert.equal(zoomed.scale, 2);
  assert.equal(zoomed.x, 100 - (100 - actual.x) * 2);
  const panned = panBy(zoomed, 10000, 10000, size, box);
  assert.deepEqual([panned.x, panned.y], [0, 0]);
  assert.equal(zoomAt(fit, 1e9, { x: 0, y: 0 }, size, box).scale, 32);
  // A small picture is centred.
  assert.deepEqual(clampView({ scale: 1, x: -50, y: 99, fit: false }, { width: 10, height: 10 }, { width: 100, height: 50 }), { scale: 1, x: 45, y: 20, fit: false });
});

test("raster sizes come from headers, and other bytes give none", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  assert.deepEqual(rasterSize(png), { width: 1, height: 1 });
  const gif = Buffer.alloc(32);
  gif.write("GIF89a");
  gif.writeUInt16LE(640, 6);
  gif.writeUInt16LE(480, 8);
  assert.deepEqual(rasterSize(gif), { width: 640, height: 480 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 200, 1, 44, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(rasterSize(jpeg), { width: 300, height: 200 });
  assert.equal(rasterSize(Buffer.from("<svg></svg>".padEnd(40))), null);
});

// ---- terminal links ----

const link = load("link.js", "wanted, position", { exec: null, home: () => "/home/me", notify: null, setShared: null });

test("a clicked path keeps its line and column in every common form", () => {
  const cases = [
    ["src/a.ts:12:5", "src/a.ts", 12, 5],
    ["src/a.ts:12:5:", "src/a.ts", 12, 5],
    ["`src/a.ts:12`", "src/a.ts", 12, null],
    ["src/a.ts(12,5):", "src/a.ts", 12, 5],
    ["src/a.ts(7)", "src/a.ts", 7, null],
    ["docs/a.md#L5C3", "docs/a.md", 5, 3],
    ["docs/a.md#L5-L9", "docs/a.md", 5, null],
    ["(./b.js)", "b.js", null, null],
    ["~/x.txt:3", "~/x.txt", 3, null],
  ];
  for (const [raw, path, line, column] of cases) {
    assert.equal(link.wanted(raw), path, raw);
    assert.deepEqual({ ...link.position(raw) }, { line, column }, raw);
  }
  assert.deepEqual({ ...link.position("a.ts:0:0") }, { line: null, column: null });
});

// ---- per-tab display ----

test("a tab's display mode survives validation, anything else is dropped", () => {
  const raw = (view) => ({ v: 1, sides: [{ tabs: [{ id: "t1", file: { path: "/r/a.csv", root: "/r", on: "box" }, view }], active: "t1" }] });
  assert.equal(validateLayout(raw({ display: "source" })).sides[0].tabs[0].view.display, "source");
  assert.equal(validateLayout(raw({ display: "evil" })).sides[0].tabs[0].view.display, undefined);
  assert.equal(validateLayout(raw({ display: "preview", side: true })).sides[0].tabs[0].file.on, "box");
});

test("the parser yields inside a long quoted cell and never displays a partial record", () => {
  const value = 'a,"b"\nc'.repeat(10000);
  const parse = new TableParse('x,"' + value.replaceAll('"', '""') + '",end', ",");
  while (!parse.done) {
    const start = parse.pos;
    parse.step(1024);
    assert.ok(parse.pos - start <= 1025);
    if (!parse.done) assert.equal(parse.rows.length, 0);
  }
  assert.deepEqual(parse.rows, [["x", value, "end"]]);
});
